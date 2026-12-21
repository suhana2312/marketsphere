import { Router } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { MarketDatabase } from '../db/database';
import type { MetricsRegistry } from '../utils/logger';
import { createAuthMiddleware } from '../middleware/auth';
import { sendSuccess } from '../middleware/http';
import { AiGatewayService } from '../services/ai-proxy';
import { newId, nowIso } from '../utils/crypto';

export function createAiRouter(
  db: MarketDatabase,
  config: AppConfig,
  metrics: MetricsRegistry,
): Router {
  const router = Router();
  const { requireAuth, optionalAuth, requireRoles } = createAuthMiddleware(config);
  const ai = new AiGatewayService(db, config);

  router.post('/ai/assistant', optionalAuth, async (req, res, next) => {
    try {
      const body = z
        .object({
          query: z.string().min(2).max(1000),
          stream: z.boolean().optional(),
        })
        .parse(req.body);

      metrics.aiRequestsTotal += 1;
      const result = await ai.askAssistant({
        query: body.query,
        user: req.user,
        correlationId: req.requestId,
      });
      if (result.status === 'fallback' || result.status === 'disabled') {
        metrics.aiFallbackTotal += 1;
      }

      if (body.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        const words = result.answer.split(' ');
        for (let i = 0; i < words.length; i += 4) {
          const chunk = words.slice(i, i + 4).join(' ') + (i + 4 < words.length ? ' ' : '');
          res.write(`event: delta\ndata: ${JSON.stringify({ text: chunk })}\n\n`);
        }
        res.write(`event: done\ndata: ${JSON.stringify(result)}\n\n`);
        res.end();
        return;
      }

      return sendSuccess(res, result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ai/feedback', requireAuth, (req, res) => {
    const body = z
      .object({
        correlationId: z.string().min(4).max(128),
        rating: z.enum(['helpful', 'needs_correction']),
        correctionNote: z.string().max(500).optional(),
      })
      .parse(req.body);
    const id = newId();
    db.run(
      `INSERT INTO ai_feedback (id, correlation_id, user_id, rating, correction_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, body.correlationId, req.user!.id, body.rating, body.correctionNote ?? null, nowIso()],
    );
    return sendSuccess(res, { id, recorded: true }, 201);
  });

  router.get('/ai/documents/search', optionalAuth, (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const chunks = ai.retrieveAuthorizedChunks(q, req.user, 5);
    return sendSuccess(res, {
      query: q,
      callerRole: req.user?.role ?? 'anonymous',
      results: chunks,
    });
  });

  router.get('/ai/requests', requireAuth, requireRoles('admin'), (_req, res) => {
    const rows = db.all(
      `SELECT id, correlation_id AS correlationId, user_role AS userRole, tenant_id AS tenantId,
              feature, provider, model, prompt_version AS promptVersion, status,
              latency_ms AS latencyMs, input_tokens AS inputTokens, output_tokens AS outputTokens,
              estimated_cost_usd AS estimatedCostUsd, error_code AS errorCode, created_at AS createdAt
       FROM ai_requests ORDER BY created_at DESC LIMIT 100`,
    );
    return sendSuccess(res, rows);
  });

  // Recommendations endpoint (proxies FastAPI recommendation engine with explainable fallback!)
  router.get('/recommendations', optionalAuth, async (req, res) => {
    const limit = Math.min(8, Math.max(1, Number(req.query.limit || 4)));
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const url = new URL(`${config.aiEngineUrl}/api/v1/recommendations`);
      url.searchParams.set('user_id', req.user?.id ?? 'guest');
      url.searchParams.set('limit', String(limit));
      if (category) url.searchParams.set('category', category);
      const resp = await fetch(url.toString(), { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        return sendSuccess(res, data);
      }
    } catch {
      // Fall back to deterministic popularity ranking from DB
    }

    const fallbackRows = db.all(
      `SELECT p.id, p.slug, p.title, p.brand, p.rating_avg AS ratingAvg, p.review_count AS reviewCount,
              p.image_url AS imageUrl, c.slug AS categorySlug,
              MIN(pv.price_cents) AS minPriceCents
       FROM products p
       JOIN categories c ON c.id = p.category_id
       JOIN product_variants pv ON pv.product_id = p.id
       WHERE p.status = 'active' ${category ? 'AND c.slug = ?' : ''}
       GROUP BY p.id
       ORDER BY p.rating_avg DESC, p.review_count DESC
       LIMIT ?`,
      category ? [category, limit] : [limit],
    );
    return sendSuccess(res, {
      strategy: 'popularity_fallback',
      explainableReason: 'Top-rated active products (cold-start or AI recommendation engine offline)',
      items: fallbackRows,
    });
  });

  return router;
}
