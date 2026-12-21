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

  // Pricing preview (proxies FastAPI deterministic pricing engine with local parity fallback)
  router.post('/pricing/preview', requireAuth, async (req, res, next) => {
    try {
      const body = z
        .object({
          items: z.array(z.object({ variantId: z.string().min(1), qty: z.number().int().positive() })).min(1),
          promotionCode: z.string().max(40).optional().nullable(),
        })
        .parse(req.body);

      const resolved = body.items.map((item) => {
        const row = db.get<{
          sku: string;
          seller_id: string;
          price_cents: number;
          commission_rate_bps: number;
        }>(
          `SELECT pv.sku, p.seller_id, pv.price_cents, s.commission_rate_bps
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           JOIN sellers s ON s.id = p.seller_id
           WHERE pv.id = ?`,
          [item.variantId],
        );
        if (!row) throw new Error(`Variant not found: ${item.variantId}`);
        return {
          sku: row.sku,
          seller_id: row.seller_id,
          unit_price_cents: row.price_cents,
          qty: item.qty,
          commission_rate_bps: row.commission_rate_bps,
        };
      });

      let promoObj: Record<string, unknown> | null = null;
      if (body.promotionCode && body.promotionCode.trim()) {
        const promo = db.get<{
          code: string;
          discount_type: string;
          discount_value: number;
          min_subtotal_cents: number;
          max_discount_cents: number | null;
          seller_id: string | null;
          is_active: number;
        }>('SELECT * FROM promotions WHERE code = ?', [body.promotionCode.trim().toUpperCase()]);
        if (promo && promo.is_active) {
          promoObj = {
            code: promo.code,
            discount_type: promo.discount_type,
            discount_value: promo.discount_value,
            min_subtotal_cents: promo.min_subtotal_cents,
            max_discount_cents: promo.max_discount_cents,
            seller_id: promo.seller_id,
          };
        }
      }

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2000);
        const resp = await fetch(`${config.aiEngineUrl}/api/v1/pricing/calculate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-request-id': req.requestId },
          body: JSON.stringify({ lines: resolved, promotion: promoObj }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (resp.ok) {
          const calc = await resp.json();
          return sendSuccess(res, { engine: 'fastapi', ...calc });
        }
      } catch {
        // Local parity fallback
      }

      const subtotal = resolved.reduce((s, l) => s + l.unit_price_cents * l.qty, 0);
      let discount = 0;
      let applied: string | null = null;
      let reason = 'No promotion applied.';
      if (promoObj && subtotal >= Number(promoObj.min_subtotal_cents)) {
        const raw =
          promoObj.discount_type === 'percentage'
            ? Math.floor((subtotal * Number(promoObj.discount_value)) / 100)
            : Number(promoObj.discount_value);
        discount = promoObj.max_discount_cents ? Math.min(raw, Number(promoObj.max_discount_cents)) : raw;
        discount = Math.max(0, Math.min(discount, subtotal));
        applied = String(promoObj.code);
        reason = `Promo ${applied} preview applied (local fallback).`;
      } else if (body.promotionCode && body.promotionCode.trim()) {
        reason = 'Promo code invalid, inactive, or subtotal below minimum.';
      }
      const shipping = subtotal >= 15000 ? 0 : 999;
      const tax = Math.round(Math.max(0, subtotal - discount) * 0.08);
      return sendSuccess(res, {
        engine: 'local_fallback',
        subtotal_cents: subtotal,
        discount_cents: discount,
        shipping_cents: shipping,
        tax_cents: tax,
        total_cents: Math.max(0, subtotal - discount) + shipping + tax,
        applied_promo: applied,
        reason,
      });
    } catch (err) {
      next(err);
    }
  });

  // Seller Bulk Feed Import (proxies FastAPI Assessment 05 bulk feed normalizer)
  router.post('/seller/feed/import', requireAuth, requireRoles('seller', 'admin'), async (req, res, next) => {
    try {
      const { rows } = z.object({ rows: z.array(z.record(z.unknown())).min(1).max(200) }).parse(req.body);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(`${config.aiEngineUrl}/api/v1/pricing/feed/normalize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-id': req.requestId },
        body: JSON.stringify({ rows }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) throw new Error('FastAPI feed engine rejected request');
      return sendSuccess(res, await resp.json());
    } catch (err) {
      next(err);
    }
  });

  // MCP Tools & Audit proxies (Admin observability)
  router.get('/ai/tools', requireAuth, requireRoles('admin', 'support_agent'), async (_req, res, next) => {
    try {
      const resp = await fetch(`${config.aiEngineUrl}/api/v1/tools`);
      if (!resp.ok) throw new Error('Unable to reach AI tool registry');
      return sendSuccess(res, await resp.json());
    } catch (err) {
      next(err);
    }
  });

  router.get('/ai/tools/audit', requireAuth, requireRoles('admin', 'support_agent'), async (_req, res, next) => {
    try {
      const resp = await fetch(`${config.aiEngineUrl}/api/v1/tools/audit`);
      if (!resp.ok) throw new Error('Unable to reach AI tool audit log');
      return sendSuccess(res, await resp.json());
    } catch (err) {
      next(err);
    }
  });

  // Stateful Agentic Workflow proxies (Assessment 07 AI + HITL Approval)
  router.post('/ai/agent/runs', requireAuth, requireRoles('support_agent', 'admin'), async (req, res, next) => {
    try {
      const body = z
        .object({
          orderId: z.string().min(3).max(64),
          requestedRefundCents: z.number().int().positive(),
          reason: z.string().min(4).max(300),
          idempotencyKey: z.string().min(4).max(128).optional(),
        })
        .parse(req.body);
      const idem = body.idempotencyKey || `ui-agent-${Date.now()}`;
      const resp = await fetch(`${config.aiEngineUrl}/api/v1/agent/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-id': req.requestId },
        body: JSON.stringify({
          order_id: body.orderId,
          requested_refund_cents: body.requestedRefundCents,
          reason: body.reason,
          initiator_role: req.user!.role,
          idempotency_key: idem,
        }),
      });
      if (!resp.ok) throw new Error('Agent workflow engine unavailable');
      return sendSuccess(res, await resp.json(), 201);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ai/agent/runs/:runId/approve', requireAuth, requireRoles('support_agent', 'admin'), async (req, res, next) => {
    try {
      const body = z
        .object({
          approved: z.boolean(),
          note: z.string().min(2).max(240),
        })
        .parse(req.body);
      const resp = await fetch(`${config.aiEngineUrl}/api/v1/agent/runs/${req.params.runId}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-id': req.requestId },
        body: JSON.stringify({
          approved: body.approved,
          approver_id: req.user!.fullName,
          approver_role: req.user!.role,
          note: body.note,
        }),
      });
      if (!resp.ok) throw new Error('Failed to submit approval decision');
      return sendSuccess(res, await resp.json());
    } catch (err) {
      next(err);
    }
  });

  return router;
}
