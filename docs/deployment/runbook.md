# Deployment, Environments, Backup/Restore & AI Observability Runbook (Assessment 14)

## Environments
- **Local (`APP_ENV=local`):** Zero-dependency `node:sqlite` + local FastAPI mock provider.
- **Staging (`APP_ENV=staging`):** Docker Compose stack with PostgreSQL 16 + `pgvector`, Redis 7, Nginx reverse proxy, immutable SHA image tags.
- **Production (`APP_ENV=production`):** HTTPS/TLS termination at reverse proxy/load balancer, private internal Docker network (`internal: true`) preventing direct DB/Redis/AI-engine exposure, secrets injected via runtime secret store (never baked into images).

## Backup & Restore Validation
```bash
# PostgreSQL backup
pg_dump "$DATABASE_URL" | gzip > backups/marketsphere_$(date +%Y%m%d_%H%M%S).sql.gz

# Restore to verification database
gunzip -c backups/marketsphere_YYYYMMDD_HHMMSS.sql.gz | psql "$VERIFY_DATABASE_URL"
```

## AI Observability & Rollback Controls
- **Metrics endpoints:** `GET /metrics` on both API (`:4000`) and AI Engine (`:8000`).
- **Alert thresholds (configured in `.env.example`):**
  - `AI_COST_BUDGET_USD_PER_DAY=10.0`
  - `AI_LATENCY_ALERT_MS=2500`
  - Fallback spike alert when `marketsphere_ai_fallbacks_total / marketsphere_ai_requests_total > 0.2`.
- **Safe Rollback:**
  - Roll back prompt template: `ACTIVE_PROMPT_VERSION=v1`
  - Disable AI immediately while preserving core commerce: `AI_ENABLED=false`
  - Roll back deployment image: re-deploy previous Git SHA tag from registry.
