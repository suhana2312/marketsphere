# MarketSphere — Multi-Vendor Commerce, Inventory & Order Platform

> **Project 04 (Advanced / Very Difficult)** — Full implementation covering all **15 mandatory assessments**, **AI & Agentic Engineering extensions**, and the **Domain-Specific Capstone Challenge** (concurrent last-item oversell protection + duplicate payment webhook deduplication).

## Live Deployment

| Service | Live URL |
|---------|----------|
| **Storefront (Main App)** | https://marketsphere-web-uumm.onrender.com |
| **Seller & Inventory Portal** | https://marketsphere-web-uumm.onrender.com/seller |
| **Admin & AI Governance Dashboard** | https://marketsphere-web-uumm.onrender.com/admin |
| **Orders, Tracking & Returns** | https://marketsphere-web-uumm.onrender.com/orders |
| **Cart & Atomic Checkout** | https://marketsphere-web-uumm.onrender.com/cart |
| **Login / Register (Demo Quick-Fill)** | https://marketsphere-web-uumm.onrender.com/login |
| **Last-Item Concurrency Demo Product** | https://marketsphere-web-uumm.onrender.com/products/pulse-reference-speaker-limited |
| **Express Commerce API** | https://marketsphere-api-uumm.onrender.com/health *(catalog: `/api/v1/products`)* |
| **FastAPI AI / Pricing / Agent Docs** | https://marketsphere-ai-engine-uumm.onrender.com/docs |
| **15-Assessment Compliance Report** | [`docs/assessment-compliance.md`](docs/assessment-compliance.md) |

> *Note: Hosted on Render free tier — the first request after inactivity may take ~30–50 seconds to wake up.*

## Quick Start (Zero-Dependency Local Mode)

### Prerequisites
- Node.js `>= 22` (tested on `v24.19.0`)
- Python `>= 3.12` (tested on `3.14.4`)

### 1. Environment Configuration
```bash
cp .env.example .env
```

### 2. Install Dependencies
```bash
npm install
pip install -r services/ai-engine/requirements.txt
```

### 3. Run Services
```bash
# Terminal 1 — Core Commerce Backend (Express + TypeScript + node:sqlite on :4000)
npm run dev:api

# Terminal 2 — FastAPI AI, Pricing, Pipeline, Recommender & Agent Engine (on :8000)
cd services/ai-engine && uvicorn app.main:app --reload --port 8000

# Terminal 3 — Next.js App Router Storefront & Dashboards (on :3000)
npm run dev:web
```

### Synthetic Demo Accounts (Password: `Password123!`)
| Role | Email |
|------|-------|
| Customer (Alice) | `alice@customer.example` |
| Customer (Bob) | `bob@customer.example` |
| Seller (Apex Gear Labs) | `maya@apexgear.example` |
| Seller (Nordic Home Studio) | `erik@nordichome.example` |
| Warehouse Operator | `ops@warehouse.example` |
| Support Agent | `help@support.example` |
| Marketplace Admin | `admin@marketsphere.example` |

## Verification & Automated Tests

```bash
# Express API typecheck, build & Vitest/Supertest suite (11 tests incl. Capstone concurrency & webhooks)
npm --workspace apps/api run typecheck
npm --workspace apps/api run build
npm --workspace apps/api test

# Next.js Web typecheck, unit test & production build
npm --workspace apps/web run typecheck
npm --workspace apps/web test
npm --workspace apps/web run build

# Python FastAPI, pricing, pipeline, recommender, MCP tools & agent tests (8 tests)
pytest services/ai-engine/tests -v

# Reproducible AI Golden Evaluation Gate (8 cases, 100% pass/schema/safety thresholds)
python services/ai-engine/eval/run_eval.py
```

## Full 15-Assessment Implementation Matrix

| # | Assessment | Key Implementation Locations |
|---|------------|------------------------------|
| 01 | Storefront, Seller UI & AI Assistant Drawer | `apps/web/src/app/**`, `apps/web/src/components/AiAssistantDrawer.tsx` |
| 02 | Commerce Backend APIs & LLM Boundary | `apps/api/src/routes/commerce.ts`, `apps/api/src/routes/ai.ts`, `services/ai-engine/app/provider.py` |
| 03 | Database Model & `pgvector` AI Retrieval Schema | `database/migrations/001..005.sql`, `apps/api/src/db/database.ts` |
| 04 | Marketplace Security & AI Threat Model | `apps/api/src/middleware/auth.ts`, `apps/api/src/services/integrations.ts`, `docs/security/ai-threat-model.md` |
| 05 | Python Pricing/Feed Engine & Knowledge Pipeline | `services/ai-engine/app/pricing_engine.py`, `services/ai-engine/app/pipeline.py`, `data/sample_catalog_v1.json` |
| 06 | FastAPI Recommendations & Grounded AI Service | `services/ai-engine/app/recommender.py`, `services/ai-engine/app/main.py` |
| 07 | Inventory Reservation Engine & Stateful Agent | `apps/api/src/services/inventory.ts`, `services/ai-engine/app/agent_workflow.py` |
| 08 | Third-Party Integrations & MCP Tool Registry | `apps/api/src/services/integrations.ts`, `services/ai-engine/app/tools_mcp.py` |
| 09 | Dockerized Marketplace & AI Runtime | `docker-compose.yml`, `apps/*/Dockerfile`, `services/ai-engine/Dockerfile`, `infra/nginx/nginx.conf` |
| 10 | Git Collaboration, CODEOWNERS & Prompt Versions | `.github/CODEOWNERS`, `.github/PULL_REQUEST_TEMPLATE.md`, `prompts/registry.json` |
| 11 | CI/CD Pipeline & Deterministic AI Eval Gate | `.github/workflows/ci-cd.yml` |
| 12 | Commerce Test Suite & AI Evaluation Harness | `apps/api/tests/commerce.test.ts`, `services/ai-engine/tests/test_ai_engine.py`, `services/ai-engine/eval/run_eval.py` |
| 13 | OpenAPI, Postman & Architecture Diagrams | `docs/openapi/api-openapi.yaml`, `docs/postman/marketsphere.postman_collection.json`, `docs/architecture/overview.md` |
| 14 | Deployment, Backups & AI Observability Runbook | `docs/deployment/runbook.md` |
| 15 | Incident Simulation, Capstone & RCA Report | `docs/incidents/rca-report.md`, `apps/api/tests/commerce.test.ts` |

See [`docs/known-limitations.md`](docs/known-limitations.md) for transparent notes on sandbox/mocked components vs. Docker/PostgreSQL production targets.

## Maintainer
- **Suhana Krishna** ([@suhana2312](https://github.com/suhana2312))
