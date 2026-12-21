# MarketSphere Architecture, ER & Data-Flow Diagrams

## 1. High-Level Service Architecture

```mermaid
flowchart LR
  User["Browser (Customer / Seller / Ops / Support / Admin)"] --> Nginx["Nginx Reverse Proxy & Rate Limiter"]
  Nginx --> Web["Next.js App Router (apps/web :3000)"]
  Nginx --> Api["Express Commerce API (apps/api :4000)"]
  Api --> DB[("PostgreSQL 16 + pgvector / node:sqlite local")]
  Api --> Redis[("Redis / Local Job Queue")]
  Api --> AI["FastAPI AI, Pricing & Agent Engine (services/ai-engine :8000)"]
  AI --> LLM["Configurable Provider Boundary (mock / OpenAI-compatible)"]
  Api --> Sandboxes["Payment, Shipping, Email & Object Storage Sandboxes"]
```

### Entity Ownership Boundaries
| Service | Authoritative Entities |
|---------|------------------------|
| **Express API (`apps/api`)** | Users, refresh tokens, sellers, warehouses, products, variants/SKUs, inventory balances, stock ledger, reservations, carts, promotions, orders, payments, webhook events, shipments, returns, refunds, commissions, settlements, reviews, audit logs, AI request metadata |
| **FastAPI Engine (`services/ai-engine`)** | Stateless deterministic pricing/feed normalization, knowledge pipeline chunking/embedding, recommendations, LLM provider boundary, MCP tool schemas & audit, checkpointed refund agent runs |
| **Next.js Frontend (`apps/web`)** | Presentation, forms (Zod), TanStack Query cache, streaming AI drawer (never enforces security or pricing authoritatively) |

## 2. Core Database ER Diagram

```mermaid
erDiagram
  USERS ||--o{ ORDERS : places
  USERS ||--o| SELLERS : owns
  SELLERS ||--o{ WAREHOUSES : operates
  SELLERS ||--o{ PRODUCTS : lists
  PRODUCTS ||--o{ PRODUCT_VARIANTS : has
  PRODUCT_VARIANTS ||--o{ INVENTORY_BALANCES : tracks
  WAREHOUSES ||--o{ INVENTORY_BALANCES : holds
  PRODUCT_VARIANTS ||--o{ STOCK_LEDGER : logs
  PRODUCT_VARIANTS ||--o{ INVENTORY_RESERVATIONS : reserves
  ORDERS ||--o{ ORDER_ITEMS : contains
  ORDERS ||--o{ PAYMENTS : paid_by
  ORDERS ||--o{ SHIPMENTS : fulfilled_by
  ORDERS ||--o{ RETURNS : has
  ORDERS ||--o{ REFUNDS : refunded_by
  ORDER_ITEMS ||--o| COMMISSIONS : accrues
  SELLERS ||--o{ SETTLEMENTS : receives
  AI_DOCUMENTS ||--o{ AI_DOCUMENT_CHUNKS : splits_into
  AGENT_RUNS ||--o{ AGENT_CHECKPOINTS : persists
  AGENT_RUNS ||--o{ AGENT_APPROVALS : gates
```

## 3. AI Assistant & Agentic Workflow Sequence Diagram

```mermaid
sequenceDiagram
  actor U as User
  participant W as Next.js Drawer
  participant A as Express API
  participant D as DB / Vector Store
  participant F as FastAPI Engine
  participant H as Human Approver

  U->>W: Ask question / submit refund workflow
  W->>A: POST /api/v1/ai/assistant (JWT + x-request-id)
  A->>A: Feature flag + prompt-injection guardrail
  A->>D: Retrieve chunks filtered by tenant, role, scope, non-revoked
  A->>F: POST /api/v1/ai/answer (authorized context chunks)
  F-->>A: Grounded answer + citations + confidence + token metadata
  A->>D: Persist metadata only (no secrets/PII prompts)
  A-->>W: SSE stream + source refs + disclaimer
  Note over F,H: For consequential write tools (refund >= $50)
  F->>H: Pause at awaiting_human_approval checkpoint
  H->>F: Approve / Reject (RBAC + idempotency key)
  F-->>U: Execute write tool once or escalate safely
```
