# Known Limitations & Mock / Sandbox Transparency

Per the assessment handbook requirement to clearly distinguish live implementations from mocks/stubs:

1. **Payment, Shipping, Email, and Object Storage Providers (Assessment 08):**
   - Implemented as realistic **sandboxes** with real HMAC-SHA256 webhook signature verification, idempotency deduplication, persistent `email_outbox`, and real local file storage validated via magic bytes (`PNG`/`JPEG`/`WebP`). No real Stripe/UPS/S3/SMTP credentials or real money transactions are used.
2. **Database Runtime Parity (Assessment 03):**
   - Full PostgreSQL 16 + `pgvector` SQL migrations are shipped in `database/migrations/001..005.sql` and wired into `docker-compose.yml`.
   - For zero-dependency local execution and automated test verification on machines without PostgreSQL installed, `apps/api` defaults to Node 24's built-in `node:sqlite` (`DatabaseSync`) with matching table names, `FOREIGN KEY`, `CHECK`, `UNIQUE`, indexes, and `BEGIN IMMEDIATE` ACID transactions.
   - To run against PostgreSQL directly, configure `DATABASE_URL` and run migrations inside the Docker Compose stack (note: wiring a `pg` async query adapter into `apps/api/src/db/` is the next step for live Postgres container cutover).
3. **AI Model Provider & Vector Embeddings:**
   - Defaults to a **deterministic zero-cost mock provider** (`LLM_PROVIDER=mock`) and **deterministic hash embeddings** (`deterministic_hash_v1`, 64 dims) so tests and CI evaluations run reproducibly without paid API keys. An OpenAI-compatible HTTP client (`openai_compatible`) with timeout, retries, backoff, and token cost tracking is implemented in `services/ai-engine/app/provider.py` and activates when `LLM_PROVIDER=openai_compatible` and `LLM_API_KEY` are provided.
4. **Redis / BullMQ & Live Cloud Hosting:**
   - Redis 7 is configured in `docker-compose.yml`, while local runtime uses a persistent SQLite `job_queue` table and an in-process reservation expiry sweeper.
   - Dockerfiles, Compose, Nginx reverse proxy, and GitHub Actions CI/CD workflows are ready for cloud deployment; no live public domain/TLS certificate is provisioned in this local environment.
5. **E2E Browser Tests:**
   - API/integration/concurrency/security tests (Vitest + Supertest), Python FastAPI/AI/Agent tests (pytest), Web unit test (Vitest), and the AI golden evaluation harness (`eval/run_eval.py`) are implemented and verified passing. Adding Playwright browser E2E specs against a running Docker stack is recommended for final live staging verification.
