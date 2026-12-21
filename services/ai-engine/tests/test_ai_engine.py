from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.main import app
from app.pricing_engine import (
    CartLineForPricing,
    PromotionRule,
    calculate_deterministic_pricing,
    normalize_bulk_feed,
)
from app.pipeline import KnowledgePipeline

client = TestClient(app)


def test_health_ready_metrics():
    assert client.get("/health").status_code == 200
    assert client.get("/ready").status_code == 200
    metrics = client.get("/metrics")
    assert metrics.status_code == 200
    assert "marketsphere_ai_requests_total" in metrics.text


def test_deterministic_pricing_and_commission():
    res = calculate_deterministic_pricing(
        lines=[
            CartLineForPricing(sku="APX-1", seller_id="apex", unit_price_cents=20000, qty=1, commission_rate_bps=1200),
            CartLineForPricing(sku="NRD-1", seller_id="nordic", unit_price_cents=10000, qty=1, commission_rate_bps=1000),
        ],
        promo=PromotionRule(code="WELCOME10", discount_type="percentage", discount_value=10, min_subtotal_cents=5000),
    )
    assert res.subtotal_cents == 30000
    assert res.discount_cents == 3000
    assert res.shipping_cents == 0  # >= $150
    assert res.total_commission_cents == 3400  # 2400 + 1000
    assert res.seller_payouts == {"apex": 17600, "nordic": 9000}


def test_bulk_feed_normalization_dedup_and_benchmark():
    rows = [
        {
            "sku": " apx 001 ",
            "title": "Headphones v1",
            "category": "Audio Gear",
            "seller_id": "apex",
            "raw_price": "$199.99",
            "stock_qty": 10,
        },
        {
            "sku": "APX-001",
            "title": "Headphones v2",
            "category": "Audio Gear",
            "seller_id": "apex",
            "raw_price": "249.50",
            "stock_qty": 12,
        },
        {"sku": "BAD-1", "title": "Invalid Price", "category": "Audio", "seller_id": "apex", "raw_price": "-5", "stock_qty": 1},
    ]
    out = normalize_bulk_feed(rows)
    assert out["accepted_count"] == 1
    assert out["duplicates_replaced"] == 1
    assert out["rejected_count"] == 1
    assert out["items"][0]["price_cents"] == 24950
    assert out["elapsed_ms"] < 500


def test_knowledge_pipeline_deduplication_and_empty_skip():
    sample = json.loads((ROOT / "data" / "sample_catalog_v1.json").read_text(encoding="utf-8"))
    pipe = KnowledgePipeline()
    out = pipe.run_batch(sample["documents"], "v1")
    assert out["input_docs"] == 5
    assert out["deduplicated"] == 1
    assert out["skipped_empty"] == 1
    assert out["chunks_emitted"] == 3
    assert len(out["chunks"][0]["embedding"]) == 64


def test_recommendations_personalized_vs_cold_start():
    cold = client.get("/api/v1/recommendations?user_id=new-visitor&limit=3").json()
    assert cold["strategy"] == "cold_start_popularity_fallback"
    assert len(cold["items"]) == 3

    warm = client.get("/api/v1/recommendations?user_id=10000000-0000-4000-8000-000000000001&limit=3").json()
    assert warm["strategy"] == "category_affinity_hybrid"
    assert "audio" in warm["explainableReason"]


def test_ai_grounded_answer_and_missing_evidence():
    res = client.post(
        "/api/v1/ai/answer",
        json={
            "query": "What is the return policy?",
            "role": "customer",
            "context_chunks": [
                {
                    "source_ref": "policy:returns-policy-v2#0",
                    "title": "Return Policy",
                    "content": "Returns accepted within 30 days.",
                    "score": 0.9,
                }
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert "30 days" in body["answer"]
    assert "policy:returns-policy-v2#0" in body["citations"]

    empty = client.post("/api/v1/ai/answer", json={"query": "Unknown alien tax?", "role": "customer", "context_chunks": []})
    assert empty.status_code == 200
    assert "could not find" in empty.json()["answer"].lower()


def test_mcp_tools_security_hitl_and_idempotency():
    # SQL injection blocked
    inj = client.post(
        "/api/v1/tools/call",
        json={"tool_name": "lookup_order_status", "arguments": {"order_id": "1; DROP TABLE orders"}, "actor_role": "customer"},
    ).json()
    assert inj["ok"] is False and inj["error"] == "UNSAFE_INPUT"

    # Unallowlisted tool denied
    unk = client.post(
        "/api/v1/tools/call",
        json={"tool_name": "execute_shell", "arguments": {"cmd": "ls"}, "actor_role": "admin"},
    ).json()
    assert unk["ok"] is False and unk["error"] == "TOOL_NOT_ALLOWLISTED"

    # Write tool requires approval
    no_hitl = client.post(
        "/api/v1/tools/call",
        json={
            "tool_name": "propose_refund_action",
            "arguments": {"order_id": "MS-2026-DEMO0001", "amount_cents": 2000, "reason": "Damaged box"},
            "actor_role": "support_agent",
            "idempotency_key": "mcp-write-1",
            "approved": False,
        },
    ).json()
    assert no_hitl["ok"] is False and no_hitl["error"] == "APPROVAL_REQUIRED"

    # Approved write tool is idempotent
    w1 = client.post(
        "/api/v1/tools/call",
        json={
            "tool_name": "propose_refund_action",
            "arguments": {"order_id": "MS-2026-DEMO0001", "amount_cents": 2000, "reason": "Damaged box"},
            "actor_role": "support_agent",
            "idempotency_key": "mcp-write-1",
            "approved": True,
        },
    ).json()
    w2 = client.post(
        "/api/v1/tools/call",
        json={
            "tool_name": "propose_refund_action",
            "arguments": {"order_id": "MS-2026-DEMO0001", "amount_cents": 2000, "reason": "Damaged box"},
            "actor_role": "support_agent",
            "idempotency_key": "mcp-write-1",
            "approved": True,
        },
    ).json()
    assert w1["ok"] is True and w1["deduplicated"] is False
    assert w2["ok"] is True and w2["deduplicated"] is True


def test_agent_workflow_hitl_approval_and_idempotency():
    # High-value refund pauses at HITL approval
    start = client.post(
        "/api/v1/agent/runs",
        json={
            "order_id": "MS-2026-DEMO0001",
            "requested_refund_cents": 15000,
            "reason": "Defective audio driver",
            "initiator_role": "support_agent",
            "idempotency_key": "agent-demo-high-1",
        },
    ).json()
    assert start["current_node"] == "awaiting_human_approval"
    assert start["requires_approval"] is True

    # Duplicate trigger returns same run
    dup = client.post(
        "/api/v1/agent/runs",
        json={
            "order_id": "MS-2026-DEMO0001",
            "requested_refund_cents": 15000,
            "reason": "Defective audio driver",
            "initiator_role": "support_agent",
            "idempotency_key": "agent-demo-high-1",
        },
    ).json()
    assert dup["deduplicated"] is True
    assert dup["run_id"] == start["run_id"]

    # Customer cannot approve
    denied = client.post(
        f"/api/v1/agent/runs/{start['run_id']}/approve",
        json={"approved": True, "approver_id": "alice", "approver_role": "customer", "note": "self approve"},
    )
    assert denied.status_code == 403

    # Support agent approves -> completed
    done = client.post(
        f"/api/v1/agent/runs/{start['run_id']}/approve",
        json={"approved": True, "approver_id": "priya", "approver_role": "support_agent", "note": "Verified damage"},
    ).json()
    assert done["current_node"] == "completed"
    assert done["outcome"]["approved_by"] == "priya"
