# Database Migrations (PostgreSQL 16 + pgvector)

MarketSphere follows strict, reviewed migration discipline (Assessment 03 & Assessment 10).

## Migration Inventory
| File | Scope | Key Guarantees |
|------|-------|----------------|
| `001_core_identity_and_sellers.sql` | Users, refresh tokens, sellers, onboarding audit, warehouses | Role `CHECK`, refresh-token family revocation, KYC audit |
| `002_catalog_and_inventory.sql` | Categories, products, variants/SKUs, inventory balances, stock ledger, reservations | `on_hand >= reserved >= 0`, append-only idempotent stock ledger, reservation expiry index |
| `003_commerce_orders_and_settlements.sql` | Carts, promotions, orders, order items, payments, webhook events, shipments, returns, refunds, commissions, settlements, reviews | Unique webhook `(provider, provider_event_id)`, idempotent refunds & orders, commission accuracy |
| `004_operations_audit_and_jobs.sql` | Audit logs, idempotency keys, retry-safe job queue | Correlation ID tracing, DLQ status & retry limits |
| `005_ai_pgvector_and_agents.sql` | `pgvector` documents/chunks, prompt registry, AI request metadata, feedback, agent runs/checkpoints/approvals, tool audits | Tenant/role/scope filtering, revocation & retention, no secret logging |

## Parity Note (Local vs Production)
- **Production / Docker / Staging (`DB_DRIVER=postgres`):** Applies these exact SQL files to PostgreSQL 16 with `pgvector/pgvector:pg16` using `SELECT ... FOR UPDATE` row locks.
- **Zero-Dependency Local / CI Test Mode (`DB_DRIVER=sqlite`):** `apps/api/src/db/database.ts` initializes Node 24's built-in `node:sqlite` (`DatabaseSync`) with matching table names, `FOREIGN KEY` enforcement, `CHECK` constraints, `UNIQUE` constraints, indexes, and `BEGIN IMMEDIATE` write-serialized transactions.

## Review Checklist for New Migrations
1. Additive-first (expand/contract) so running services remain compatible.
2. Every FK and hot filter path has an explicit index.
3. No destructive `DROP COLUMN`/`DROP TABLE` without a prior deprecation PR.
4. Rollback steps documented in PR description.
5. Reviewed by `@marketsphere/db-owners` (see `.github/CODEOWNERS`).
