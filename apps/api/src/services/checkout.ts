import type { MarketDatabase } from '../db/database';
import { newId, nowIso } from '../utils/crypto';
import { Errors, type AuthUser } from '../utils/errors';
import { InventoryService } from './inventory';
import { writeAuditLog, sendSandboxEmail } from './audit';

export interface ShippingAddressInput {
  fullName: string;
  line1: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface CheckoutItemInput {
  variantId: string;
  qty: number;
}

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  promotionCode: string | null;
  paymentId: string;
  paymentStatus: string;
  providerPaymentId: string;
  reservationExpiresAt: string | null;
  deduplicated: boolean;
}

// Explicit order state machine (Assessment 02)
export const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending_payment: ['paid', 'cancelled'],
  paid: ['partially_fulfilled', 'fulfilled', 'shipped', 'cancelled', 'refund_pending', 'partially_refunded', 'refunded'],
  partially_fulfilled: ['fulfilled', 'shipped', 'partially_refunded', 'refunded'],
  fulfilled: ['shipped', 'delivered', 'refund_pending', 'partially_refunded', 'refunded'],
  shipped: ['delivered', 'refund_pending', 'partially_refunded', 'refunded'],
  delivered: ['refund_pending', 'partially_refunded', 'refunded'],
  refund_pending: ['partially_refunded', 'refunded', 'delivered'],
  partially_refunded: ['refunded'],
  refunded: [],
  cancelled: [],
};

export function assertValidOrderTransition(from: string, to: string): void {
  const allowed = ORDER_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw Errors.unprocessable(
      `Invalid order state transition from '${from}' to '${to}'`,
      'INVALID_ORDER_TRANSITION',
    );
  }
}

export class CheckoutService {
  private readonly inventory: InventoryService;

  constructor(
    private readonly db: MarketDatabase,
    private readonly reservationTtlSeconds: number,
  ) {
    this.inventory = new InventoryService(db);
  }

  private calculatePromotionDiscount(
    promoCode: string,
    userId: string,
    items: Array<{ sellerId: string; lineTotalCents: number }>,
    subtotalCents: number,
  ): { promotionId: string; discountCents: number; code: string } {
    const normalized = promoCode.trim().toUpperCase();
    const promo = this.db.get<{
      id: string;
      code: string;
      discount_type: 'percentage' | 'fixed';
      discount_value: number;
      min_subtotal_cents: number;
      max_discount_cents: number | null;
      usage_limit: number | null;
      per_user_limit: number;
      used_count: number;
      seller_id: string | null;
      starts_at: string;
      ends_at: string;
      is_active: number;
    }>('SELECT * FROM promotions WHERE code = ?', [normalized]);

    if (!promo || !promo.is_active) {
      throw Errors.badRequest(`Promotion code '${normalized}' is invalid or inactive`, undefined, 'INVALID_PROMO');
    }

    const now = nowIso();
    if (now < promo.starts_at || now > promo.ends_at) {
      throw Errors.badRequest(`Promotion code '${normalized}' is expired or not yet active`, undefined, 'PROMO_EXPIRED');
    }
    if (promo.usage_limit !== null && promo.used_count >= promo.usage_limit) {
      throw Errors.badRequest(`Promotion code '${normalized}' has reached its global usage limit`, undefined, 'PROMO_LIMIT_REACHED');
    }

    const userUses = this.db.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM promotion_redemptions WHERE promotion_id = ? AND user_id = ?',
      [promo.id, userId],
    );
    if ((userUses?.c ?? 0) >= promo.per_user_limit) {
      throw Errors.conflict(
        `You have already reached the per-user redemption limit for '${normalized}'`,
        'PROMO_USER_LIMIT_EXCEEDED',
      );
    }

    const eligibleSubtotal = promo.seller_id
      ? items.filter((i) => i.sellerId === promo.seller_id).reduce((s, i) => s + i.lineTotalCents, 0)
      : subtotalCents;

    if (eligibleSubtotal < promo.min_subtotal_cents) {
      throw Errors.badRequest(
        `Promotion '${normalized}' requires a minimum subtotal of $${(promo.min_subtotal_cents / 100).toFixed(2)}`,
        undefined,
        'PROMO_MIN_SUBTOTAL',
      );
    }

    let rawDiscount =
      promo.discount_type === 'percentage'
        ? Math.floor((eligibleSubtotal * promo.discount_value) / 100)
        : promo.discount_value;

    if (promo.max_discount_cents !== null) {
      rawDiscount = Math.min(rawDiscount, promo.max_discount_cents);
    }
    const discountCents = Math.max(0, Math.min(rawDiscount, eligibleSubtotal));
    return { promotionId: promo.id, discountCents, code: promo.code };
  }

  public createOrderFromItems(params: {
    user: AuthUser;
    items?: CheckoutItemInput[];
    shippingAddress: ShippingAddressInput;
    promotionCode?: string | null;
    idempotencyKey: string;
    correlationId: string;
  }): OrderSummary {
    return this.db.withTransaction(() => {
      // Idempotency check: duplicate checkout returns existing order cleanly
      const existingOrder = this.db.get<{
        id: string;
        order_number: string;
        status: string;
        currency: string;
        subtotal_cents: number;
        discount_cents: number;
        shipping_cents: number;
        tax_cents: number;
        total_cents: number;
        promotion_code: string | null;
      }>('SELECT * FROM orders WHERE idempotency_key = ?', [params.idempotencyKey]);

      if (existingOrder) {
        const pay = this.db.get<{ id: string; status: string; provider_payment_id: string }>(
          'SELECT id, status, provider_payment_id FROM payments WHERE order_id = ? LIMIT 1',
          [existingOrder.id],
        );
        return {
          id: existingOrder.id,
          orderNumber: existingOrder.order_number,
          status: existingOrder.status,
          currency: existingOrder.currency,
          subtotalCents: existingOrder.subtotal_cents,
          discountCents: existingOrder.discount_cents,
          shippingCents: existingOrder.shipping_cents,
          taxCents: existingOrder.tax_cents,
          totalCents: existingOrder.total_cents,
          promotionCode: existingOrder.promotion_code,
          paymentId: pay?.id ?? '',
          paymentStatus: pay?.status ?? 'initiated',
          providerPaymentId: pay?.provider_payment_id ?? '',
          reservationExpiresAt: null,
          deduplicated: true,
        };
      }

      // Load requested items or user's server-side cart
      let requestedItems = params.items;
      if (!requestedItems || requestedItems.length === 0) {
        const cart = this.db.get<{ id: string }>('SELECT id FROM carts WHERE user_id = ?', [
          params.user.id,
        ]);
        if (!cart) throw Errors.badRequest('Cart is empty');
        const rows = this.db.all<{ variant_id: string; qty: number }>(
          'SELECT variant_id, qty FROM cart_items WHERE cart_id = ?',
          [cart.id],
        );
        requestedItems = rows.map((r) => ({ variantId: r.variant_id, qty: r.qty }));
      }
      if (requestedItems.length === 0) {
        throw Errors.badRequest('No items provided for checkout');
      }

      // Aggregate duplicate variant IDs in request so users can't bypass stock checks by splitting lines
      const qtyByVariant = new Map<string, number>();
      for (const item of requestedItems) {
        if (!Number.isInteger(item.qty) || item.qty <= 0 || item.qty > 50) {
          throw Errors.badRequest('Each item quantity must be an integer between 1 and 50');
        }
        qtyByVariant.set(item.variantId, (qtyByVariant.get(item.variantId) ?? 0) + item.qty);
      }

      // Resolve authoritative server prices (NEVER trust client-supplied prices!)
      const resolved: Array<{
        variantId: string;
        productId: string;
        sellerId: string;
        sku: string;
        titleSnapshot: string;
        unitPriceCents: number;
        qty: number;
        lineTotalCents: number;
        warehouseId: string;
      }> = [];

      const orderId = newId();
      let lastExpiresAt: string | null = null;

      for (const [variantId, qty] of qtyByVariant.entries()) {
        const v = this.db.get<{
          id: string;
          product_id: string;
          sku: string;
          variant_title: string;
          product_title: string;
          price_cents: number;
          seller_id: string;
          product_status: string;
          seller_status: string;
          is_active: number;
        }>(
          `SELECT pv.id, pv.product_id, pv.sku, pv.title AS variant_title, p.title AS product_title,
                  pv.price_cents, p.seller_id, p.status AS product_status, s.status AS seller_status, pv.is_active
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           JOIN sellers s ON s.id = p.seller_id
           WHERE pv.id = ?`,
          [variantId],
        );

        if (!v || !v.is_active || v.product_status !== 'active' || v.seller_status !== 'approved') {
          throw Errors.badRequest(`Variant '${variantId}' is unavailable for purchase`);
        }

        // Atomic stock reservation inside transaction (prevents overselling!)
        const resv = this.inventory.reserveStock({
          variantId,
          userId: params.user.id,
          orderId,
          qty,
          ttlSeconds: this.reservationTtlSeconds,
          idempotencyKey: `chk-${params.idempotencyKey}-${variantId}`,
        });
        lastExpiresAt = resv.expiresAt;

        resolved.push({
          variantId,
          productId: v.product_id,
          sellerId: v.seller_id,
          sku: v.sku,
          titleSnapshot: `${v.product_title} — ${v.variant_title}`,
          unitPriceCents: v.price_cents,
          qty,
          lineTotalCents: v.price_cents * qty,
          warehouseId: resv.warehouseId,
        });
      }

      const subtotalCents = resolved.reduce((s, i) => s + i.lineTotalCents, 0);
      let discountCents = 0;
      let promoApplied: { promotionId: string; code: string; discountCents: number } | null = null;
      if (params.promotionCode && params.promotionCode.trim().length > 0) {
        promoApplied = this.calculatePromotionDiscount(
          params.promotionCode,
          params.user.id,
          resolved,
          subtotalCents,
        );
        discountCents = promoApplied.discountCents;
      }

      const shippingCents = subtotalCents >= 15000 ? 0 : 999;
      const taxable = Math.max(0, subtotalCents - discountCents);
      const taxCents = Math.round(taxable * 0.08);
      const totalCents = taxable + shippingCents + taxCents;

      const ts = nowIso();
      const orderNumber = `MS-${new Date().getUTCFullYear()}-${orderId.slice(0, 8).toUpperCase()}`;

      this.db.run(
        `INSERT INTO orders (id, order_number, customer_id, status, currency, subtotal_cents, discount_cents,
          shipping_cents, tax_cents, total_cents, promotion_code, shipping_address_json, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, 'pending_payment', 'USD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          orderNumber,
          params.user.id,
          subtotalCents,
          discountCents,
          shippingCents,
          taxCents,
          totalCents,
          promoApplied?.code ?? null,
          JSON.stringify(params.shippingAddress),
          params.idempotencyKey,
          ts,
          ts,
        ],
      );

      for (const item of resolved) {
        this.db.run(
          `INSERT INTO order_items (id, order_id, seller_id, product_id, variant_id, warehouse_id, sku,
            title_snapshot, unit_price_cents, qty, fulfilled_qty, refunded_qty, line_total_cents, fulfillment_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending')`,
          [
            newId(),
            orderId,
            item.sellerId,
            item.productId,
            item.variantId,
            item.warehouseId,
            item.sku,
            item.titleSnapshot,
            item.unitPriceCents,
            item.qty,
            item.lineTotalCents,
          ],
        );
      }

      if (promoApplied) {
        this.db.run(
          `INSERT INTO promotion_redemptions (id, promotion_id, order_id, user_id, amount_cents, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [newId(), promoApplied.promotionId, orderId, params.user.id, discountCents, ts],
        );
        this.db.run(
          'UPDATE promotions SET used_count = used_count + 1 WHERE id = ?',
          [promoApplied.promotionId],
        );
      }

      // Create sandbox payment intent
      const paymentId = newId();
      const providerPaymentId = `pay_sbx_${paymentId.slice(0, 12)}`;
      this.db.run(
        `INSERT INTO payments (id, order_id, provider, provider_payment_id, amount_cents, currency, status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, 'sandbox', ?, ?, 'USD', 'initiated', ?, ?, ?)`,
        [paymentId, orderId, providerPaymentId, totalCents, `pay-init-${params.idempotencyKey}`, ts, ts],
      );

      // Clear cart if checkout originated from cart
      if (!params.items || params.items.length === 0) {
        const cart = this.db.get<{ id: string }>('SELECT id FROM carts WHERE user_id = ?', [
          params.user.id,
        ]);
        if (cart) {
          this.db.run('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
        }
      }

      writeAuditLog(this.db, {
        correlationId: params.correlationId,
        actor: params.user,
        action: 'order.checkout_created',
        entityType: 'order',
        entityId: orderId,
        metadata: { orderNumber, totalCents, itemCount: resolved.length, promo: promoApplied?.code ?? null },
      });

      sendSandboxEmail(
        this.db,
        params.user.email,
        `Order ${orderNumber} received — awaiting payment`,
        'order_created',
        { orderNumber, totalCents },
        `email-order-created-${orderId}`,
      );

      return {
        id: orderId,
        orderNumber,
        status: 'pending_payment',
        currency: 'USD',
        subtotalCents,
        discountCents,
        shippingCents,
        taxCents,
        totalCents,
        promotionCode: promoApplied?.code ?? null,
        paymentId,
        paymentStatus: 'initiated',
        providerPaymentId,
        reservationExpiresAt: lastExpiresAt,
        deduplicated: false,
      };
    });
  }
}
