-- =============================================================================
-- Migration 005: AI-Ready Data Model, pgvector Embeddings, Retrieval & Agents
-- Assessment 03 AI, 04 AI, 07 AI, 08 AI, 10 AI:
--   - Tenant- and role-aware document/chunk metadata
--   - Embedding version, source reference, access scope, retention & revocation
--   - Prompt version registry & AI request metadata (no secrets/PII logged)
--   - Agent run state, checkpoints, HITL approvals & tool audit trail
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS ai_documents (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL,
  seller_id         UUID REFERENCES sellers(id),
  source_type       TEXT NOT NULL CHECK (source_type IN ('product','policy','order_summary','faq','seller_sop')),
  source_id         TEXT NOT NULL,
  title             TEXT NOT NULL,
  access_scope      TEXT NOT NULL CHECK (access_scope IN ('public','customer_self','seller_tenant','support','admin')),
  allowed_roles     TEXT[] NOT NULL DEFAULT ARRAY['customer','seller','warehouse_operator','support_agent','admin'],
  content_hash      TEXT NOT NULL,
  retention_until   TIMESTAMPTZ,
  revoked_at        TIMESTAMPTZ,
  is_deleted        BOOLEAN NOT NULL DEFAULT FALSE,
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_docs_scope_active ON ai_documents(tenant_id, access_scope)
  WHERE is_deleted = FALSE AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS ai_document_chunks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id       UUID NOT NULL REFERENCES ai_documents(id) ON DELETE CASCADE,
  tenant_id         TEXT NOT NULL,
  access_scope      TEXT NOT NULL,
  allowed_roles     TEXT[] NOT NULL,
  chunk_index       INTEGER NOT NULL,
  content           TEXT NOT NULL,
  source_ref        TEXT NOT NULL,
  embedding_version TEXT NOT NULL,
  embedding         vector(64) NOT NULL,
  retention_until   TIMESTAMPTZ,
  revoked_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(document_id, chunk_index, embedding_version)
);

CREATE INDEX IF NOT EXISTS idx_ai_chunks_tenant_scope ON ai_document_chunks(tenant_id, access_scope)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ai_chunks_embedding_ivfflat ON ai_document_chunks
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 16);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL,
  version           TEXT NOT NULL,
  owner             TEXT NOT NULL,
  change_rationale  TEXT NOT NULL,
  template_hash     TEXT NOT NULL,
  is_active         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(name, version)
);

CREATE TABLE IF NOT EXISTS ai_requests (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  correlation_id    TEXT NOT NULL,
  user_id           UUID REFERENCES users(id),
  user_role         TEXT,
  tenant_id         TEXT NOT NULL,
  feature           TEXT NOT NULL,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  prompt_version    TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('ok','fallback','blocked_policy','error','disabled')),
  latency_ms        INTEGER NOT NULL,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
  error_code        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_requests_time ON ai_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_requests_correlation ON ai_requests(correlation_id);

CREATE TABLE IF NOT EXISTS ai_feedback (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id      UUID REFERENCES ai_requests(id) ON DELETE SET NULL,
  correlation_id  TEXT NOT NULL,
  user_id         UUID NOT NULL REFERENCES users(id),
  rating          TEXT NOT NULL CHECK (rating IN ('helpful','needs_correction')),
  correction_note TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_name   TEXT NOT NULL,
  correlation_id  TEXT NOT NULL,
  initiator_id    UUID NOT NULL REFERENCES users(id),
  initiator_role  TEXT NOT NULL,
  tenant_id       TEXT NOT NULL,
  current_state   TEXT NOT NULL,
  iteration_count INTEGER NOT NULL DEFAULT 0,
  max_iterations  INTEGER NOT NULL DEFAULT 6,
  status          TEXT NOT NULL CHECK (status IN ('running','awaiting_approval','completed','failed','escalated','cancelled')),
  state_json      JSONB NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_number     INTEGER NOT NULL,
  node_name       TEXT NOT NULL,
  state_json      JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(run_id, step_number)
);

CREATE TABLE IF NOT EXISTS agent_approvals (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id            UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  action_type       TEXT NOT NULL,
  proposed_payload  JSONB NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by        UUID REFERENCES users(id),
  decision_note     TEXT,
  decided_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tool_audit_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  correlation_id    TEXT NOT NULL,
  run_id            UUID REFERENCES agent_runs(id),
  tool_name         TEXT NOT NULL,
  tool_mode         TEXT NOT NULL CHECK (tool_mode IN ('read','write')),
  actor_id          UUID REFERENCES users(id),
  actor_role        TEXT,
  idempotency_key   TEXT,
  input_summary     TEXT NOT NULL,
  outcome           TEXT NOT NULL CHECK (outcome IN ('allowed','denied','error','compensated')),
  latency_ms        INTEGER NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
