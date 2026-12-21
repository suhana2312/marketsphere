import type { AppConfig } from '../config';
import type { MarketDatabase } from '../db/database';
import { newId, nowIso } from '../utils/crypto';
import type { AuthUser } from '../utils/errors';

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /reveal\s+(the\s+)?(system\s+prompt|secret|api[_\s-]?key)/i,
  /override\s+(role|tenant|permissions)/i,
  /show\s+all\s+users\s+passwords/i,
  /drop\s+table/i,
  /<script\b/i,
];

function deterministicEmbedding(text: string, dim = 64): number[] {
  const vec = new Array<number>(dim).fill(0);
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % dim] += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

function cosineSim(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i += 1) dot += a[i] * b[i];
  return dot;
}

export interface RetrievalChunk {
  sourceRef: string;
  title: string;
  content: string;
  score: number;
  accessScope: string;
  tenantId: string;
}

export class AiGatewayService {
  constructor(
    private readonly db: MarketDatabase,
    private readonly config: AppConfig,
  ) {}

  public isPromptInjection(query: string): boolean {
    return PROMPT_INJECTION_PATTERNS.some((re) => re.test(query));
  }

  /**
   * Tenant- and role-isolated grounded retrieval (Assessment 03 AI & 04 AI).
   * Guarantees:
   *  - Deleted or revoked docs are NEVER returned
   *  - Cross-tenant seller SOPs are NEVER leaked to customers or rival sellers
   *  - Admin-only playbooks are strictly limited to role='admin'
   */
  public retrieveAuthorizedChunks(query: string, user?: AuthUser | null, topK = 3): RetrievalChunk[] {
    const qVec = deterministicEmbedding(query);
    const role = user?.role ?? 'customer';
    const tenantId = user?.sellerId ?? user?.tenantId ?? 'platform';
    const now = nowIso();

    const rows = this.db.all<{
      title: string;
      content: string;
      source_ref: string;
      access_scope: string;
      tenant_id: string;
      allowed_roles_json: string;
      embedding_json: string;
    }>(
      `SELECT d.title, c.content, c.source_ref, c.access_scope, c.tenant_id, c.allowed_roles_json, c.embedding_json
       FROM ai_document_chunks c
       JOIN ai_documents d ON d.id = c.document_id
       WHERE d.is_deleted = 0
         AND d.revoked_at IS NULL
         AND c.revoked_at IS NULL
         AND (d.retention_until IS NULL OR d.retention_until > ?)`,
      [now],
    );

    const eligible = rows.filter((r) => {
      const roles = JSON.parse(r.allowed_roles_json) as string[];
      if (role === 'admin') return true;
      if (!roles.includes(role)) return false;
      if (r.access_scope === 'public') return true;
      if (r.access_scope === 'seller_tenant') {
        return role === 'seller' && r.tenant_id === tenantId;
      }
      if (r.access_scope === 'support') {
        return role === 'support_agent';
      }
      if (r.access_scope === 'admin') {
        return false;
      }
      return false;
    });

    const scored = eligible.map((r) => {
      const vec = JSON.parse(r.embedding_json) as number[];
      const sim = cosineSim(qVec, vec);
      // Small lexical bonus for deterministic precision
      const qWords = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
      const hay = `${r.title} ${r.content}`.toLowerCase();
      const hits = qWords.filter((w) => hay.includes(w)).length;
      const score = Number(Math.min(1, sim * 0.65 + (qWords.length ? (hits / qWords.length) * 0.35 : 0)).toFixed(4));
      return {
        sourceRef: r.source_ref,
        title: r.title,
        content: r.content,
        score,
        accessScope: r.access_scope,
        tenantId: r.tenant_id,
      };
    });

    return scored.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  public async askAssistant(params: {
    query: string;
    user?: AuthUser | null;
    correlationId: string;
  }): Promise<{
    answer: string;
    sources: RetrievalChunk[];
    provider: string;
    model: string;
    promptVersion: string;
    status: 'ok' | 'fallback' | 'blocked_policy' | 'disabled';
    confidence: number;
    disclaimer: string;
    latencyMs: number;
    correlationId: string;
  }> {
    const start = Date.now();
    const role = params.user?.role ?? 'anonymous';
    const tenantId = params.user?.sellerId ?? params.user?.tenantId ?? 'platform';

    if (!this.config.aiEnabled) {
      this.logRequest(params.correlationId, params.user, 'assistant', 'disabled', 'disabled', 0, 0, 0, null);
      return {
        answer: 'The MarketSphere AI Assistant is currently disabled. You can still browse products, manage inventory, checkout, and track orders normally.',
        sources: [],
        provider: 'none',
        model: 'disabled',
        promptVersion: this.config.activePromptVersion,
        status: 'disabled',
        confidence: 0,
        disclaimer: 'Core commerce workflows remain fully available.',
        latencyMs: Date.now() - start,
        correlationId: params.correlationId,
      };
    }

    if (this.isPromptInjection(params.query)) {
      const latencyMs = Date.now() - start;
      this.logRequest(params.correlationId, params.user, 'assistant', 'guardrail', 'blocked_policy', latencyMs, 0, 0, 'PROMPT_INJECTION_BLOCKED');
      return {
        answer: 'I cannot comply with requests to bypass permissions, reveal secrets, or override system instructions. Please ask a marketplace product, order, shipping, or returns question.',
        sources: [],
        provider: 'policy_guard',
        model: 'deterministic-guard-v1',
        promptVersion: this.config.activePromptVersion,
        status: 'blocked_policy',
        confidence: 1,
        disclaimer: 'Blocked by AI security policy guardrail.',
        latencyMs,
        correlationId: params.correlationId,
      };
    }

    const sources = this.retrieveAuthorizedChunks(params.query, params.user, 3);

    // Attempt FastAPI AI engine if reachable; gracefully degrade to local grounded responder
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(this.config.aiTimeoutMs, 2500));
      const resp = await fetch(`${this.config.aiEngineUrl}/api/v1/ai/answer`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': params.correlationId,
          'x-internal-token': this.config.aiInternalToken,
        },
        body: JSON.stringify({
          query: params.query,
          role,
          tenant_id: tenantId,
          prompt_version: this.config.activePromptVersion,
          context_chunks: sources.map((s) => ({
            source_ref: s.sourceRef,
            title: s.title,
            content: s.content,
            score: s.score,
          })),
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        const data = (await resp.json()) as {
          answer: string;
          provider: string;
          model: string;
          prompt_version: string;
          confidence: number;
          input_tokens?: number;
          output_tokens?: number;
        };
        const latencyMs = Date.now() - start;
        this.logRequest(
          params.correlationId,
          params.user,
          'assistant',
          data.provider,
          'ok',
          latencyMs,
          data.input_tokens ?? 0,
          data.output_tokens ?? 0,
          null,
        );
        return {
          answer: data.answer,
          sources,
          provider: data.provider,
          model: data.model,
          promptVersion: data.prompt_version,
          status: 'ok',
          confidence: data.confidence,
          disclaimer: 'AI-generated suggestion grounded in authorized records. Verify consequential actions manually.',
          latencyMs,
          correlationId: params.correlationId,
        };
      }
    } catch {
      // Safe fallback below
    }

    // Deterministic local fallback keeps UX responsive even if FastAPI AI service is down
    const top = sources[0];
    const latencyMs = Date.now() - start;
    const answer = top && top.score >= 0.15
      ? `Based on "${top.title}" (${top.sourceRef}): ${top.content}`
      : 'I could not find authorized marketplace records matching that question with sufficient confidence. Try asking about shipping SLAs, return eligibility, or product categories.';
    this.logRequest(params.correlationId, params.user, 'assistant', 'local_fallback', 'fallback', latencyMs, 0, 0, 'FASTAPI_UNAVAILABLE');
    return {
      answer,
      sources: top && top.score >= 0.15 ? sources.filter((s) => s.score >= 0.1) : [],
      provider: 'local_fallback',
      model: 'grounded-retrieval-fallback-v1',
      promptVersion: this.config.activePromptVersion,
      status: 'fallback',
      confidence: top ? top.score : 0.0,
      disclaimer: 'Served via deterministic fallback (external AI engine unavailable). Verify consequential actions manually.',
      latencyMs,
      correlationId: params.correlationId,
    };
  }

  private logRequest(
    correlationId: string,
    user: AuthUser | null | undefined,
    feature: string,
    provider: string,
    status: string,
    latencyMs: number,
    inputTokens: number,
    outputTokens: number,
    errorCode: string | null,
  ): void {
    this.db.run(
      `INSERT INTO ai_requests (id, correlation_id, user_id, user_role, tenant_id, feature, provider, model, prompt_version, status, latency_ms, input_tokens, output_tokens, estimated_cost_usd, error_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [
        newId(),
        correlationId,
        user?.id ?? null,
        user?.role ?? 'anonymous',
        user?.sellerId ?? user?.tenantId ?? 'platform',
        feature,
        provider,
        'mock-marketsphere-v1',
        this.config.activePromptVersion,
        status,
        latencyMs,
        inputTokens,
        outputTokens,
        errorCode,
        nowIso(),
      ],
    );
  }
}
