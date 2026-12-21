from __future__ import annotations

import math
import re
import time
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class FeedLineItem(BaseModel):
    sku: str = Field(min_length=2, max_length=64)
    title: str = Field(min_length=2, max_length=160)
    category: str = Field(min_length=2, max_length=80)
    seller_id: str = Field(min_length=2, max_length=80)
    raw_price: str | float | int
    currency: str = Field(default="USD", min_length=3, max_length=3)
    stock_qty: int = Field(ge=0)
    commission_rate_bps: int = Field(default=1200, ge=0, le=5000)

    @field_validator("sku")
    @classmethod
    def normalize_sku(cls, v: str) -> str:
        return re.sub(r"\s+", "-", v.strip().upper())

    @field_validator("currency")
    @classmethod
    def upper_currency(cls, v: str) -> str:
        return v.strip().upper()


class NormalizedFeedItem(BaseModel):
    sku: str
    title: str
    slug: str
    category: str
    seller_id: str
    price_cents: int
    currency: str
    stock_qty: int
    commission_rate_bps: int
    estimated_commission_cents: int
    estimated_net_cents: int


class PromotionRule(BaseModel):
    code: str
    discount_type: Literal["percentage", "fixed"]
    discount_value: int = Field(gt=0)
    min_subtotal_cents: int = Field(default=0, ge=0)
    max_discount_cents: int | None = Field(default=None, gt=0)
    seller_id: str | None = None


class CartLineForPricing(BaseModel):
    sku: str
    seller_id: str
    unit_price_cents: int = Field(gt=0)
    qty: int = Field(gt=0)
    commission_rate_bps: int = Field(default=1200, ge=0, le=5000)


class PricingBreakdown(BaseModel):
    subtotal_cents: int
    discount_cents: int
    shipping_cents: int
    tax_cents: int
    total_cents: int
    total_commission_cents: int
    seller_payouts: dict[str, int]
    applied_promo: str | None = None
    reason: str


def parse_price_to_cents(raw: str | float | int) -> int:
    """Deterministically parses currency strings/numbers to integer cents."""
    if isinstance(raw, bool):
        raise ValueError("Boolean is not a valid price")
    if isinstance(raw, (int, float)):
        if math.isnan(raw) or math.isinf(raw) or raw <= 0:
            raise ValueError("Price must be a finite positive number")
        d = Decimal(str(raw))
    else:
        cleaned = re.sub(r"[^0-9.\-]", "", raw.strip())
        if not cleaned:
            raise ValueError(f"Invalid price string: {raw!r}")
        d = Decimal(cleaned)
    if d <= 0:
        raise ValueError("Price must be greater than zero")
    cents = (d * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return int(cents)


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower().strip()).strip("-")[:80]


def calculate_commission_cents(gross_cents: int, rate_bps: int) -> tuple[int, int]:
    """Returns (commission_cents, net_payout_cents) using integer ROUND_HALF_UP."""
    if gross_cents < 0:
        raise ValueError("gross_cents cannot be negative")
    if not (0 <= rate_bps <= 5000):
        raise ValueError("rate_bps must be between 0 and 5000")
    commission = int(
        (Decimal(gross_cents) * Decimal(rate_bps) / Decimal(10000)).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
    )
    return commission, gross_cents - commission


def calculate_deterministic_pricing(
    lines: list[CartLineForPricing],
    promo: PromotionRule | None = None,
    tax_rate_bps: int = 800,
) -> PricingBreakdown:
    if not lines:
        raise ValueError("At least one cart line is required")

    subtotal = sum(line.unit_price_cents * line.qty for line in lines)
    discount = 0
    applied_promo: str | None = None
    reason = "No promotion applied."

    if promo is not None:
        eligible = (
            sum(
                line.unit_price_cents * line.qty
                for line in lines
                if line.seller_id == promo.seller_id
            )
            if promo.seller_id
            else subtotal
        )
        if eligible < promo.min_subtotal_cents:
            reason = (
                f"Promo {promo.code} skipped: eligible subtotal "
                f"${eligible/100:.2f} below minimum ${promo.min_subtotal_cents/100:.2f}."
            )
        else:
            raw_disc = (
                (eligible * promo.discount_value) // 100
                if promo.discount_type == "percentage"
                else promo.discount_value
            )
            if promo.max_discount_cents is not None:
                raw_disc = min(raw_disc, promo.max_discount_cents)
            discount = max(0, min(raw_disc, eligible))
            applied_promo = promo.code.upper()
            reason = f"Promo {applied_promo} applied deterministically (-${discount/100:.2f})."

    shipping = 0 if subtotal >= 15000 else 999
    taxable = max(0, subtotal - discount)
    tax = int(
        (Decimal(taxable) * Decimal(tax_rate_bps) / Decimal(10000)).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
    )
    total = taxable + shipping + tax

    total_comm = 0
    payouts: dict[str, int] = {}
    for line in lines:
        gross = line.unit_price_cents * line.qty
        comm, net = calculate_commission_cents(gross, line.commission_rate_bps)
        total_comm += comm
        payouts[line.seller_id] = payouts.get(line.seller_id, 0) + net

    return PricingBreakdown(
        subtotal_cents=subtotal,
        discount_cents=discount,
        shipping_cents=shipping,
        tax_cents=tax,
        total_cents=total,
        total_commission_cents=total_comm,
        seller_payouts=payouts,
        applied_promo=applied_promo,
        reason=reason,
    )


def normalize_bulk_feed(raw_rows: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Validates, deduplicates (last-write-wins by normalized SKU), and normalizes a seller price feed.
    Tracks rejected rows safely without crashing the entire batch.
    """
    started = time.perf_counter()
    accepted_by_sku: dict[str, NormalizedFeedItem] = {}
    rejected: list[dict[str, Any]] = []
    duplicates_replaced = 0

    for idx, row in enumerate(raw_rows):
        try:
            item = FeedLineItem.model_validate(row)
            price_cents = parse_price_to_cents(item.raw_price)
            comm, net = calculate_commission_cents(price_cents, item.commission_rate_bps)
            normalized = NormalizedFeedItem(
                sku=item.sku,
                title=item.title.strip(),
                slug=slugify(item.title),
                category=slugify(item.category),
                seller_id=item.seller_id.strip(),
                price_cents=price_cents,
                currency=item.currency,
                stock_qty=item.stock_qty,
                commission_rate_bps=item.commission_rate_bps,
                estimated_commission_cents=comm,
                estimated_net_cents=net,
            )
            if normalized.sku in accepted_by_sku:
                duplicates_replaced += 1
            accepted_by_sku[normalized.sku] = normalized
        except Exception as exc:
            rejected.append({"row_index": idx, "sku": row.get("sku"), "error": str(exc)[:180]})

    elapsed_ms = round((time.perf_counter() - started) * 1000, 3)
    return {
        "input_count": len(raw_rows),
        "accepted_count": len(accepted_by_sku),
        "duplicates_replaced": duplicates_replaced,
        "rejected_count": len(rejected),
        "elapsed_ms": elapsed_ms,
        "items": [i.model_dump() for i in accepted_by_sku.values()],
        "rejected": rejected,
    }
