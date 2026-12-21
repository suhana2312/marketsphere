# MarketSphere Incident Simulation & RCA Report (Assessment 15 + AI Extension)

## 1. Commerce Incident Simulations & Remediations

| Incident | Root Cause (Before Guard) | Fix / Prevention Implemented | Regression Test |
|----------|---------------------------|------------------------------|-----------------|
| **Overselling Last Item** | Non-atomic read-then-write stock decrement allowed two concurrent checkouts to succeed when `qty = 1` | Atomic `BEGIN IMMEDIATE` (SQLite) / `SELECT ... FOR UPDATE` (PostgreSQL) with conditional `UPDATE ... WHERE (on_hand_qty - reserved_qty) >= ?` and `CHECK(reserved_qty <= on_hand_qty)` | `CAPSTONE: prevents overselling...` |
| **Stale Stock (Abandoned Cart)** | Active reservations held indefinitely after user abandoned checkout | `inventory_reservations.expires_at` TTL + background sweep worker (`sweepExpiredReservations`) releases stock and cancels stale `pending_payment` orders | `releases expired abandoned-cart reservations...` |
| **Duplicate Payment Webhook** | Retried provider webhook could commit stock twice or double-accrue seller commission | `UNIQUE(provider, provider_event_id)` in `webhook_events` + `INSERT OR IGNORE` on `commissions` and `stock_ledger` | `CAPSTONE: verifies HMAC signatures, deduplicates...` |
| **Payment / Order Amount Mismatch** | Tampered or mismatched webhook payload amount marked order paid | Strict check `payload.amountCents === order.total_cents`; rejects with `409 PAYMENT_AMOUNT_MISMATCH` and logs failed webhook event | `blocks payment/order amount mismatch...` |
| **Slow Catalog Search** | Unindexed full scans | Composite indexes on `(seller_id, status)`, `(category_id, status)`, pagination cap (`limit <= 50`), and PostgreSQL GIN full-text index | `database/migrations/002_catalog_and_inventory.sql` |
| **Failed Shipping Callback** | Transient carrier failure dropped silently | Failed callback persists `last_callback_error` and enqueues idempotent `shipping.retry_notification` job | `apps/api/src/services/integrations.ts` |
| **Duplicate Refund / Over-Refund** | Repeated support click refunded customer twice | `UNIQUE(idempotency_key)` on `refunds` + cumulative balance check against `payments.amount_cents` | `handles partial fulfillment, idempotent refunds...` |

## 2. AI & Agentic Incident Exercise
- **Simulated Scenario:** Upstream LLM provider outage (`SIMULATE_AI_OUTAGE=true`) combined with an unsafe tool injection attempt (`1; DROP TABLE orders`) and a runaway refund retry.
- **Detection:** Correlation ID (`x-request-id`) links `ai_requests` (`status='fallback'`), Prometheus counter `marketsphere_ai_fallbacks_total`, and `tool_audit_events` (`outcome='denied'`, `note='Unsafe input blocked'`).
- **Containment:** Set `AI_ENABLED=false` (or roll back `ACTIVE_PROMPT_VERSION=v1`) without restarting core checkout or order APIs.
- **Recovery:** Re-enable provider once healthy; verify idempotency keys prevented duplicate refunds (`deduplicated: true`) and confirm `python services/ai-engine/eval/run_eval.py` exits `0` with `gate_passed: true`.
