from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    app_env: str = os.getenv("APP_ENV", "local")
    ai_enabled: bool = os.getenv("AI_ENABLED", "true").lower() != "false"
    llm_provider: str = os.getenv("LLM_PROVIDER", "mock")
    llm_model: str = os.getenv("LLM_MODEL", "mock-marketsphere-v1")
    llm_api_base_url: str = os.getenv("LLM_API_BASE_URL", "https://api.openai.com/v1")
    llm_api_key: str = os.getenv("LLM_API_KEY", "")
    llm_timeout_seconds: float = float(os.getenv("LLM_TIMEOUT_SECONDS", "15"))
    llm_max_tokens: int = int(os.getenv("LLM_MAX_TOKENS", "600"))
    llm_max_retries: int = int(os.getenv("LLM_MAX_RETRIES", "2"))
    embedding_version: str = os.getenv("EMBEDDING_PROVIDER", "deterministic_hash_v1")
    embedding_dim: int = int(os.getenv("EMBEDDING_DIMENSION", "64"))
    active_prompt_version: str = os.getenv("ACTIVE_PROMPT_VERSION", "v2")
    agent_max_iterations: int = int(os.getenv("AGENT_MAX_ITERATIONS", "6"))
    refund_approval_threshold_cents: int = int(
        os.getenv("AGENT_APPROVAL_REQUIRED_REFUND_THRESHOLD_CENTS", "5000")
    )
    max_concurrent_ai_requests: int = int(os.getenv("AI_MAX_CONCURRENCY", "10"))
    rate_limit_per_min: int = int(os.getenv("AI_RATE_LIMIT_PER_MIN", "60"))
    cost_budget_usd_per_day: float = float(os.getenv("AI_COST_BUDGET_USD_PER_DAY", "10.0"))
    latency_alert_ms: int = int(os.getenv("AI_LATENCY_ALERT_MS", "2500"))
    internal_token: str = os.getenv("AI_INTERNAL_TOKEN", "")
    simulate_provider_outage: bool = os.getenv("SIMULATE_AI_OUTAGE", "false").lower() == "true"


def get_settings() -> Settings:
    return Settings()
