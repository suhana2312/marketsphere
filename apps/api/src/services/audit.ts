import type { MarketDatabase } from '../db/database';
import { newId, nowIso } from '../utils/crypto';
import type { AuthUser } from '../utils/errors';

export function writeAuditLog(
  db: MarketDatabase,
  params: {
    correlationId: string;
    actor?: AuthUser | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  },
): void {
  db.run(
    `INSERT INTO audit_logs (id, correlation_id, actor_id, actor_role, action, entity_type, entity_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      params.correlationId,
      params.actor?.id ?? null,
      params.actor?.role ?? null,
      params.action,
      params.entityType,
      params.entityId ?? null,
      JSON.stringify(params.metadata ?? {}),
      nowIso(),
    ],
  );
}

export function enqueueJob(
  db: MarketDatabase,
  jobType: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  maxAttempts = 3,
): { id: string; duplicate: boolean } {
  const existing = db.get<{ id: string }>(
    'SELECT id FROM job_queue WHERE idempotency_key = ?',
    [idempotencyKey],
  );
  if (existing) {
    return { id: existing.id, duplicate: true };
  }
  const id = newId();
  const ts = nowIso();
  db.run(
    `INSERT INTO job_queue (id, job_type, payload_json, idempotency_key, status, attempts, max_attempts, next_run_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
    [id, jobType, JSON.stringify(payload), idempotencyKey, maxAttempts, ts, ts, ts],
  );
  return { id, duplicate: false };
}

export function sendSandboxEmail(
  db: MarketDatabase,
  toEmail: string,
  subject: string,
  template: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
): { id: string; deduplicated: boolean } {
  const existing = db.get<{ id: string }>(
    'SELECT id FROM email_outbox WHERE idempotency_key = ?',
    [idempotencyKey],
  );
  if (existing) return { id: existing.id, deduplicated: true };
  const id = newId();
  db.run(
    `INSERT INTO email_outbox (id, to_email, subject, template, payload_json, idempotency_key, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'sent_sandbox', ?)`,
    [id, toEmail, subject, template, JSON.stringify(payload), idempotencyKey, nowIso()],
  );
  return { id, deduplicated: false };
}
