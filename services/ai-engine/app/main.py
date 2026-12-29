from __future__ import annotations

import json
import time
import uuid
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .agent_workflow import StatefulAgentEngine
from .config import get_settings
from .pipeline import KnowledgePipeline
from .pricing_engine import (
    CartLineForPricing,
    PromotionRule,
    calculate_deterministic_pricing,
    normalize_bulk_feed,
)
from .provider import ContextChunk, PROMPT_TEMPLATES, ProviderBoundary
from .recommender import recommend_products
from .tools_mcp import McpToolRegistry

settings = get_settings()
provider = ProviderBoundary(settings)
tool_registry = McpToolRegistry()
agent_engine = StatefulAgentEngine(tool_registry, settings.refund_approval_threshold_cents)
pipeline = KnowledgePipeline(settings.embedding_version, settings.embedding_dim)

metrics = {
    "requests_total": 0,
    "ai_answers_total": 0,
    "ai_fallbacks_total": 0,
    "tool_calls_total": 0,
    "agent_runs_total": 0,
}

app = FastAPI(
    title="MarketSphere AI, Pricing & Recommendation Engine",
    version="1.0.0",
    description=(
        "FastAPI microservice covering deterministic pricing/feed processing (Assessment 05), "
        "AI data/knowledge pipeline (Assessment 05 AI), recommendations (Assessment 06), "
        "grounded LLM orchestration (Assessment 06 AI), stateful agentic workflows (Assessment 07 AI), "
        "and MCP-compatible controlled tools (Assessment 08 AI)."
    ),
)


@app.middleware("http")
async def correlation_and_metrics(request: Request, call_next):
    corr_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    started = time.perf_counter()
    metrics["requests_total"] += 1
    response: Response = await call_next(request)
    response.headers["x-request-id"] = corr_id
    duration_ms = round((time.perf_counter() - started) * 1000, 2)
    if settings.app_env != "test":
        print(
            json.dumps(
                {
                    "service": "marketsphere-ai-engine",
                    "request_id": corr_id,
                    "method": request.method,
                    "path": request.url.path,
                    "status": response.status_code,
                    "duration_ms": duration_ms,
                }
            )
        )
    return response


@app.get("/")
async def root() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "marketsphere-ai-engine",
        "status": "healthy",
        "docs": "/docs",
        "health": "/health",
        "ready": "/ready",
    }


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "marketsphere-ai-engine",
        "status": "healthy",
        "ai_enabled": settings.ai_enabled,
        "llm_provider": settings.llm_provider,
        "prompt_version": settings.active_prompt_version,
    }


@app.get("/ready")
async def ready() -> dict[str, Any]:
    return {
        "ok": True,
        "checks": {
            "provider_boundary": "ready",
            "tool_registry": f"{len(tool_registry.definitions)} tools",
            "prompts": list(PROMPT_TEMPLATES.keys()),
        },
    }


@app.get("/metrics")
async def prometheus_metrics() -> Response:
    lines = [
        f"marketsphere_ai_requests_total {metrics['requests_total']}",
        f"marketsphere_ai_answers_total {metrics['ai_answers_total']}",
        f"marketsphere_ai_fallbacks_total {metrics['ai_fallbacks_total']}",
        f"marketsphere_ai_tool_calls_total {metrics['tool_calls_total']}",
        f"marketsphere_ai_agent_runs_total {metrics['agent_runs_total']}",
    ]
    return Response(content="\n".join(lines) + "\n", media_type="text/plain; version=0.0.4")


# ---------------------------------------------------------------------------
# Assessment 05: Deterministic Pricing & Bulk Feed Engine
# ---------------------------------------------------------------------------
class PricingCalcRequest(BaseModel):
    lines: list[CartLineForPricing]
    promotion: PromotionRule | None = None
    tax_rate_bps: int = Field(default=800, ge=0, le=2500)


@app.post("/api/v1/pricing/calculate")
async def calculate_pricing(body: PricingCalcRequest) -> dict[str, Any]:
    try:
        return calculate_deterministic_pricing(body.lines, body.promotion, body.tax_rate_bps).model_dump()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class FeedImportRequest(BaseModel):
    rows: list[dict[str, Any]]


@app.post("/api/v1/pricing/feed/normalize")
async def normalize_feed(body: FeedImportRequest) -> dict[str, Any]:
    return normalize_bulk_feed(body.rows)


# ---------------------------------------------------------------------------
# Assessment 05 AI: Knowledge & Embedding Pipeline
# ---------------------------------------------------------------------------
class PipelineRunRequest(BaseModel):
    dataset_version: str = "v1"
    docs: list[dict[str, Any]]


@app.post("/api/v1/pipeline/ingest")
async def ingest_pipeline(body: PipelineRunRequest) -> dict[str, Any]:
    return pipeline.run_batch(body.docs, body.dataset_version)


# ---------------------------------------------------------------------------
# Assessment 06: Recommendation & Discovery Service
# ---------------------------------------------------------------------------
@app.get("/api/v1/recommendations")
async def recommendations(
    user_id: str = "guest",
    category: str | None = None,
    limit: int = 4,
) -> dict[str, Any]:
    safe_limit = max(1, min(12, limit))
    return recommend_products(user_id=user_id, category=category, limit=safe_limit)


# ---------------------------------------------------------------------------
# Assessment 06 AI: Grounded LLM Answer Boundary
# ---------------------------------------------------------------------------
class AiAnswerRequest(BaseModel):
    query: str = Field(min_length=2, max_length=1000)
    role: str = "customer"
    tenant_id: str = "platform"
    prompt_version: str | None = None
    context_chunks: list[ContextChunk] = Field(default_factory=list)


@app.post("/api/v1/ai/answer")
async def ai_answer(body: AiAnswerRequest) -> dict[str, Any]:
    if not settings.ai_enabled:
        raise HTTPException(status_code=503, detail="AI features are disabled by feature flag")
    metrics["ai_answers_total"] += 1
    result = await provider.generate_grounded_answer(
        query=body.query,
        role=body.role,
        chunks=body.context_chunks,
        prompt_version=body.prompt_version,
    )
    if result.fallback_used:
        metrics["ai_fallbacks_total"] += 1
    return result.model_dump()


@app.get("/api/v1/ai/prompts")
async def list_prompts() -> dict[str, Any]:
    return {
        "active_version": settings.active_prompt_version,
        "versions": {
            k: {"owner": v["owner"], "rationale": v["rationale"]}
            for k, v in PROMPT_TEMPLATES.items()
        },
    }


# ---------------------------------------------------------------------------
# Assessment 08 AI: MCP-Compatible Controlled Tool Calling
# ---------------------------------------------------------------------------
@app.get("/api/v1/tools")
async def list_tools() -> dict[str, Any]:
    return {"tools": tool_registry.list_tools()}


class ToolCallRequest(BaseModel):
    tool_name: str
    arguments: dict[str, Any]
    actor_role: str = "customer"
    idempotency_key: str | None = None
    approved: bool = False


@app.post("/api/v1/tools/call")
async def call_tool(body: ToolCallRequest, request: Request) -> dict[str, Any]:
    metrics["tool_calls_total"] += 1
    corr_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    return tool_registry.call_tool(
        tool_name=body.tool_name,
        arguments=body.arguments,
        actor_role=body.actor_role,
        correlation_id=corr_id,
        idempotency_key=body.idempotency_key,
        approved=body.approved,
    )


@app.get("/api/v1/tools/audit")
async def tool_audit() -> dict[str, Any]:
    return {"events": [e.model_dump() for e in tool_registry.audit_log[-50:]]}


# ---------------------------------------------------------------------------
# Assessment 07 AI: Stateful Agentic Workflow & HITL Approval
# ---------------------------------------------------------------------------
class AgentStartRequest(BaseModel):
    order_id: str
    requested_refund_cents: int = Field(gt=0)
    reason: str = Field(min_length=4, max_length=300)
    initiator_role: str = "support_agent"
    idempotency_key: str = Field(min_length=4, max_length=128)


@app.post("/api/v1/agent/runs")
async def start_agent_run(body: AgentStartRequest, request: Request) -> dict[str, Any]:
    metrics["agent_runs_total"] += 1
    corr_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    return agent_engine.start_refund_workflow(
        order_id=body.order_id,
        requested_refund_cents=body.requested_refund_cents,
        reason=body.reason,
        initiator_role=body.initiator_role,
        idempotency_key=body.idempotency_key,
        correlation_id=corr_id,
    )


@app.get("/api/v1/agent/runs/{run_id}")
async def get_agent_run(run_id: str) -> dict[str, Any]:
    state = agent_engine.runs.get(run_id)
    if not state:
        raise HTTPException(status_code=404, detail="Agent run not found")
    return state.model_dump()


class AgentApprovalRequest(BaseModel):
    approved: bool
    approver_id: str
    approver_role: str
    note: str = Field(min_length=2, max_length=240)


@app.post("/api/v1/agent/runs/{run_id}/approve")
async def approve_agent_run(run_id: str, body: AgentApprovalRequest, request: Request) -> dict[str, Any]:
    corr_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    try:
        return agent_engine.approve_or_reject(
            run_id=run_id,
            approved=body.approved,
            approver_id=body.approver_id,
            approver_role=body.approver_role,
            note=body.note,
            correlation_id=corr_id,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
