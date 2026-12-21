import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { MarketDatabase } from '../db/database';
import type { MetricsRegistry } from '../utils/logger';
import { Errors } from '../utils/errors';
import {
  hashPassword,
  newId,
  nowIso,
  sha256,
  signJwt,
  slugify,
  verifyJwt,
  verifyPassword,
} from '../utils/crypto';
import { createAuthMiddleware } from '../middleware/auth';
import { sendSuccess } from '../middleware/http';
import { InventoryService } from '../services/inventory';
import { CheckoutService } from '../services/checkout';
import { IntegrationsService, saveSafeImageUpload } from '../services/integrations';
import { writeAuditLog, sendSandboxEmail } from '../services/audit';
import { signHmacWebhook } from '../utils/crypto';
import { sanitizePlainText } from '../utils/sanitize';

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createCommerceRouter(
  db: MarketDatabase,
  config: AppConfig,
  metrics: MetricsRegistry,
  authLimiter: ReturnType<typeof import('express-rate-limit').default>,
): Router {
  const router = Router();
  const { requireAuth, requireRoles } = createAuthMiddleware(config);
  const inventory = new InventoryService(db);
  const checkout = new CheckoutService(db, config.reservationTtlSeconds);
  const integrations = new IntegrationsService(
    db,
    config.paymentWebhookSecret,
    config.shippingWebhookSecret,
    metrics,
  );

  // ---------------------------------------------------------------------------
  // Helper: issue access + rotating refresh tokens
  // ---------------------------------------------------------------------------
  function issueTokens(user: {
    id: string;
    email: string;
    full_name: string;
    role: 'customer' | 'seller' | 'warehouse_operator' | 'support_agent' | 'admin';
    tenant_id: string;
  }) {
    const seller = db.get<{ id: string }>('SELECT id FROM sellers WHERE owner_user_id = ?', [user.id]);
    const accessToken = signJwt(
      {
        sub: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        tenantId: user.tenant_id,
        sellerId: seller?.id ?? null,
        type: 'access',
      },
      config.jwtAccessSecret,
      config.jwtAccessTtlSeconds,
    );
    const familyId = newId();
    const refreshId = newId();
    const refreshToken = signJwt(
      {
        sub: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        tenantId: user.tenant_id,
        sellerId: seller?.id ?? null,
        type: 'refresh',
      },
      config.jwtRefreshSecret,
      config.jwtRefreshTtlSeconds,
      refreshId,
    );
    const expiresAt = new Date(Date.now() + config.jwtRefreshTtlSeconds * 1000).toISOString();
    db.run(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [refreshId, user.id, sha256(refreshToken), familyId, expiresAt, nowIso()],
    );
    return {
      accessToken,
      refreshToken,
      expiresIn: config.jwtAccessTtlSeconds,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        tenantId: user.tenant_id,
        sellerId: seller?.id ?? null,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 1. Auth & Sessions
  // ---------------------------------------------------------------------------
  const registerSchema = z.object({
    email: z.string().email().max(180),
    password: z.string().min(8).max(128),
    fullName: z.string().min(2).max(120),
    role: z.enum(['customer', 'seller']).default('customer'),
  });

  router.post(
    '/auth/register',
    authLimiter,
    asyncHandler((req, res) => {
      const body = registerSchema.parse(req.body);
      const email = body.email.toLowerCase().trim();
      const exists = db.get('SELECT id FROM users WHERE email = ?', [email]);
      if (exists) throw Errors.conflict('An account with this email already exists', 'EMAIL_IN_USE');

      const id = newId();
      const ts = nowIso();
      db.run(
        `INSERT INTO users (id, email, password_hash, full_name, role, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'platform', 1, ?, ?)`,
        [id, email, hashPassword(body.password), body.fullName.trim(), body.role, ts, ts],
      );
      writeAuditLog(db, {
        correlationId: req.requestId,
        action: 'auth.registered',
        entityType: 'user',
        entityId: id,
        metadata: { role: body.role },
      });
      const user = db.get<{
        id: string;
        email: string;
        full_name: string;
        role: 'customer' | 'seller';
        tenant_id: string;
      }>('SELECT id, email, full_name, role, tenant_id FROM users WHERE id = ?', [id])!;
      return sendSuccess(res, issueTokens(user), 201);
    }),
  );

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  router.post(
    '/auth/login',
    authLimiter,
    asyncHandler((req, res) => {
      const body = loginSchema.parse(req.body);
      const email = body.email.toLowerCase().trim();
      const user = db.get<{
        id: string;
        email: string;
        password_hash: string;
        full_name: string;
        role: 'customer' | 'seller' | 'warehouse_operator' | 'support_agent' | 'admin';
        tenant_id: string;
        is_active: number;
      }>('SELECT * FROM users WHERE email = ?', [email]);
      if (!user || !user.is_active || !verifyPassword(body.password, user.password_hash)) {
        throw Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
      }
      return sendSuccess(res, issueTokens(user));
    }),
  );

  router.post(
    '/auth/refresh',
    authLimiter,
    asyncHandler((req, res) => {
      const { refreshToken } = z.object({ refreshToken: z.string().min(10) }).parse(req.body);
      let payload;
      try {
        payload = verifyJwt(refreshToken, config.jwtRefreshSecret, 'refresh');
      } catch {
        throw Errors.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }
      const tokenHash = sha256(refreshToken);
      const stored = db.get<{ id: string; user_id: string; family_id: string; revoked_at: string | null }>(
        'SELECT id, user_id, family_id, revoked_at FROM refresh_tokens WHERE token_hash = ?',
        [tokenHash],
      );
      if (!stored || stored.revoked_at) {
        if (stored) {
          // Reuse detected: revoke entire family
          db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL', [
            nowIso(),
            stored.family_id,
          ]);
        }
        throw Errors.unauthorized('Refresh token revoked or reused', 'TOKEN_REVOKED');
      }
      const user = db.get<{
        id: string;
        email: string;
        full_name: string;
        role: 'customer' | 'seller' | 'warehouse_operator' | 'support_agent' | 'admin';
        tenant_id: string;
      }>('SELECT id, email, full_name, role, tenant_id FROM users WHERE id = ?', [payload.sub]);
      if (!user) throw Errors.unauthorized();
      const next = issueTokens(user);
      db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?', [nowIso(), stored.id]);
      return sendSuccess(res, next);
    }),
  );

  router.post(
    '/auth/logout',
    requireAuth,
    asyncHandler((req, res) => {
      const parsed = z.object({ refreshToken: z.string().optional() }).parse(req.body ?? {});
      if (parsed.refreshToken) {
        db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND user_id = ?', [
          nowIso(),
          sha256(parsed.refreshToken),
          req.user!.id,
        ]);
      } else {
        db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [
          nowIso(),
          req.user!.id,
        ]);
      }
      return sendSuccess(res, { loggedOut: true });
    }),
  );

  router.get('/auth/me', requireAuth, (req, res) => {
    return sendSuccess(res, req.user);
  });

  // ---------------------------------------------------------------------------
  // 2. Public Catalog, Sellers, Categories, Product Detail & Reviews
  // ---------------------------------------------------------------------------
  router.get('/sellers', (_req, res) => {
    const sellers = db.all(
      `SELECT id, business_name AS businessName, slug FROM sellers WHERE status = 'approved' ORDER BY business_name ASC`,
    );
    return sendSuccess(res, sellers);
  });

  router.get('/categories', (_req, res) => {
    const categories = db.all('SELECT id, slug, name FROM categories ORDER BY name ASC');
    return sendSuccess(res, categories);
  });

  router.get('/products', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const sellerId = typeof req.query.sellerId === 'string' ? req.query.sellerId.trim() : '';
    const minPrice = req.query.minPrice ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : null;
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'featured';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
    const offset = (page - 1) * limit;

    const conditions: string[] = ["p.status = 'active'", "s.status = 'approved'"];
    const params: Array<string | number> = [];

    if (q) {
      conditions.push('(LOWER(p.title) LIKE ? OR LOWER(p.description) LIKE ? OR LOWER(p.brand) LIKE ?)');
      const like = `%${q.toLowerCase()}%`;
      params.push(like, like, like);
    }
    if (category) {
      conditions.push('(c.slug = ? OR c.id = ?)');
      params.push(category, category);
    }
    if (sellerId) {
      conditions.push('p.seller_id = ?');
      params.push(sellerId);
    }
    if (minPrice !== null && Number.isFinite(minPrice)) {
      conditions.push('pv_agg.min_price_cents >= ?');
      params.push(minPrice);
    }
    if (maxPrice !== null && Number.isFinite(maxPrice)) {
      conditions.push('pv_agg.min_price_cents <= ?');
      params.push(maxPrice);
    }

    const orderBy =
      sort === 'price_asc'
        ? 'pv_agg.min_price_cents ASC'
        : sort === 'price_desc'
          ? 'pv_agg.min_price_cents DESC'
          : sort === 'rating'
            ? 'p.rating_avg DESC'
            : 'p.created_at DESC';

    const where = conditions.join(' AND ');
    const baseFrom = `
      FROM products p
      JOIN sellers s ON s.id = p.seller_id
      JOIN categories c ON c.id = p.category_id
      JOIN (
        SELECT pv.product_id,
               MIN(pv.price_cents) AS min_price_cents,
               MAX(pv.price_cents) AS max_price_cents,
               COUNT(DISTINCT pv.id) AS variant_count,
               COALESCE(SUM(ib.on_hand_qty - ib.reserved_qty), 0) AS available_stock
        FROM product_variants pv
        LEFT JOIN inventory_balances ib ON ib.variant_id = pv.id
        WHERE pv.is_active = 1
        GROUP BY pv.product_id
      ) pv_agg ON pv_agg.product_id = p.id
    `;

    const totalRow = db.get<{ c: number }>(`SELECT COUNT(*) AS c ${baseFrom} WHERE ${where}`, params);
    const rows = db.all(
      `SELECT p.id, p.slug, p.title, p.description, p.brand, p.rating_avg AS ratingAvg,
              p.review_count AS reviewCount, p.image_url AS imageUrl,
              s.id AS sellerId, s.business_name AS sellerName,
              c.slug AS categorySlug, c.name AS categoryName,
              pv_agg.min_price_cents AS minPriceCents, pv_agg.max_price_cents AS maxPriceCents,
              pv_agg.variant_count AS variantCount, pv_agg.available_stock AS availableStock
       ${baseFrom}
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    return sendSuccess(res, rows, 200, {
      page,
      limit,
      total: Number(totalRow?.c ?? 0),
      totalPages: Math.max(1, Math.ceil(Number(totalRow?.c ?? 0) / limit)),
    });
  });

  router.get('/products/:slugOrId', (req, res) => {
    const product = db.get<{
      id: string;
      slug: string;
      title: string;
      description: string;
      brand: string;
      status: string;
      rating_avg: number;
      review_count: number;
      image_url: string;
      seller_id: string;
      seller_name: string;
      category_slug: string;
      category_name: string;
    }>(
      `SELECT p.*, s.business_name AS seller_name, c.slug AS category_slug, c.name AS category_name
       FROM products p
       JOIN sellers s ON s.id = p.seller_id
       JOIN categories c ON c.id = p.category_id
       WHERE p.slug = ? OR p.id = ?`,
      [req.params.slugOrId, req.params.slugOrId],
    );
    if (!product) throw Errors.notFound('Product not found');

    const variants = db.all<{
      id: string;
      sku: string;
      title: string;
      attributes_json: string;
      price_cents: number;
      compare_at_cents: number | null;
      currency: string;
      weight_grams: number;
      available_qty: number;
      reserved_qty: number;
      on_hand_qty: number;
    }>(
      `SELECT pv.id, pv.sku, pv.title, pv.attributes_json, pv.price_cents, pv.compare_at_cents,
              pv.currency, pv.weight_grams,
              COALESCE(SUM(ib.on_hand_qty), 0) AS on_hand_qty,
              COALESCE(SUM(ib.reserved_qty), 0) AS reserved_qty,
              COALESCE(SUM(ib.on_hand_qty - ib.reserved_qty), 0) AS available_qty
       FROM product_variants pv
       LEFT JOIN inventory_balances ib ON ib.variant_id = pv.id
       WHERE pv.product_id = ? AND pv.is_active = 1
       GROUP BY pv.id`,
      [product.id],
    );

    const reviews = db.all(
      `SELECT r.id, r.rating, r.title, r.comment, r.is_verified AS isVerified, r.created_at AS createdAt,
              u.full_name AS authorName
       FROM reviews r
       JOIN users u ON u.id = r.user_id
       WHERE r.product_id = ?
       ORDER BY r.created_at DESC
       LIMIT 25`,
      [product.id],
    );

    return sendSuccess(res, {
      id: product.id,
      slug: product.slug,
      title: product.title,
      description: product.description,
      brand: product.brand,
      status: product.status,
      ratingAvg: product.rating_avg,
      reviewCount: product.review_count,
      imageUrl: product.image_url,
      sellerId: product.seller_id,
      sellerName: product.seller_name,
      categorySlug: product.category_slug,
      categoryName: product.category_name,
      variants: variants.map((v) => ({
        id: v.id,
        sku: v.sku,
        title: v.title,
        attributes: JSON.parse(v.attributes_json),
        priceCents: v.price_cents,
        compareAtCents: v.compare_at_cents,
        currency: v.currency,
        weightGrams: v.weight_grams,
        onHandQty: v.on_hand_qty,
        reservedQty: v.reserved_qty,
        availableQty: v.available_qty,
      })),
      reviews,
    });
  });

  router.post(
    '/products/:productId/reviews',
    requireAuth,
    asyncHandler((req, res) => {
      const body = z
        .object({
          rating: z.number().int().min(1).max(5),
          title: z.string().min(2).max(120),
          comment: z.string().min(4).max(1200),
        })
        .parse(req.body);
      const product = db.get<{ id: string }>('SELECT id FROM products WHERE id = ?', [req.params.productId]);
      if (!product) throw Errors.notFound('Product not found');

      const purchased = db.get<{ order_id: string }>(
        `SELECT oi.order_id FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.customer_id = ? AND oi.product_id = ? AND o.status IN ('paid','shipped','delivered','fulfilled')
         LIMIT 1`,
        [req.user!.id, product.id],
      );

      const id = newId();
      db.run(
        `INSERT INTO reviews (id, product_id, user_id, order_id, rating, title, comment, is_verified, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          product.id,
          req.user!.id,
          purchased?.order_id ?? null,
          body.rating,
          sanitizePlainText(body.title, 120),
          sanitizePlainText(body.comment, 1200),
          purchased ? 1 : 0,
          nowIso(),
        ],
      );
      const stats = db.get<{ avg_r: number; cnt: number }>(
        'SELECT AVG(rating) AS avg_r, COUNT(*) AS cnt FROM reviews WHERE product_id = ?',
        [product.id],
      );
      db.run('UPDATE products SET rating_avg = ?, review_count = ? WHERE id = ?', [
        Number((stats?.avg_r ?? body.rating).toFixed(2)),
        stats?.cnt ?? 1,
        product.id,
      ]);
      return sendSuccess(res, { id, isVerified: Boolean(purchased) }, 201);
    }),
  );

  // ---------------------------------------------------------------------------
  // 3. Promotions (public list of active promos)
  // ---------------------------------------------------------------------------
  router.get('/promotions', (_req, res) => {
    const promos = db.all(
      `SELECT code, title, discount_type AS discountType, discount_value AS discountValue,
              min_subtotal_cents AS minSubtotalCents, max_discount_cents AS maxDiscountCents,
              ends_at AS endsAt
       FROM promotions WHERE is_active = 1`,
    );
    return sendSuccess(res, promos);
  });

  // ---------------------------------------------------------------------------
  // 4. Seller Onboarding & Seller Portal (Strict ownership isolation)
  // ---------------------------------------------------------------------------
  router.post(
    '/sellers/apply',
    requireAuth,
    asyncHandler((req, res) => {
      const body = z
        .object({
          businessName: z.string().min(2).max(120),
          supportEmail: z.string().email(),
          taxIdMasked: z.string().min(4).max(32).default('XX-XXX0000'),
        })
        .parse(req.body);
      const existing = db.get('SELECT id FROM sellers WHERE owner_user_id = ?', [req.user!.id]);
      if (existing) throw Errors.conflict('Seller application already exists for this user');

      const sellerId = newId();
      const ts = nowIso();
      const slug = `${slugify(body.businessName)}-${sellerId.slice(0, 6)}`;
      db.withTransaction(() => {
        db.run(
          `INSERT INTO sellers (id, owner_user_id, business_name, slug, tax_id_masked, support_email,
            commission_rate_bps, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1200, 'pending', ?, ?)`,
          [sellerId, req.user!.id, body.businessName, slug, body.taxIdMasked, body.supportEmail, ts, ts],
        );
        db.run(
          `INSERT INTO seller_onboarding_events (id, seller_id, actor_id, from_status, to_status, note, created_at)
           VALUES (?, ?, ?, NULL, 'pending', 'Application submitted', ?)`,
          [newId(), sellerId, req.user!.id, ts],
        );
        db.run(
          `INSERT INTO warehouses (id, seller_id, code, name, region, is_active, created_at)
           VALUES (?, ?, ?, ?, 'us-central', 1, ?)`,
          [newId(), sellerId, `WH-${sellerId.slice(0, 6).toUpperCase()}`, `${body.businessName} Default Hub`, ts],
        );
        if (req.user!.role === 'customer') {
          db.run(`UPDATE users SET role = 'seller', tenant_id = ?, updated_at = ? WHERE id = ?`, [
            sellerId,
            ts,
            req.user!.id,
          ]);
        }
      });
      return sendSuccess(res, { id: sellerId, status: 'pending', slug }, 201);
    }),
  );

  router.get('/sellers/me', requireAuth, requireRoles('seller', 'admin'), (req, res) => {
    const seller = db.get('SELECT * FROM sellers WHERE owner_user_id = ?', [req.user!.id]);
    if (!seller) throw Errors.notFound('No seller profile found for this account');
    return sendSuccess(res, seller);
  });

  function resolveSellerId(user: NonNullable<Request['user']>): string {
    if (user.sellerId) return user.sellerId;
    const row = db.get<{ id: string }>('SELECT id FROM sellers WHERE owner_user_id = ?', [user.id]);
    if (!row) throw Errors.forbidden('Seller profile required');
    return row.id;
  }

  router.get('/seller/products', requireAuth, requireRoles('seller', 'admin'), (req, res) => {
    const sellerId = req.user!.role === 'admin' && typeof req.query.sellerId === 'string'
      ? req.query.sellerId
      : req.user!.role === 'admin'
        ? null
        : resolveSellerId(req.user!);
    const rows = db.all(
      `SELECT p.id, p.slug, p.title, p.description, p.brand, p.status, p.rating_avg AS ratingAvg,
              p.review_count AS reviewCount, p.image_url AS imageUrl, c.name AS categoryName,
              p.category_id AS categoryId, s.business_name AS sellerName,
              COUNT(DISTINCT pv.id) AS variantCount,
              COALESCE(MIN(pv.price_cents), 0) AS minPriceCents,
              COALESCE(SUM(ib.on_hand_qty - ib.reserved_qty), 0) AS availableStock,
              p.created_at AS createdAt
       FROM products p
       JOIN categories c ON c.id = p.category_id
       JOIN sellers s ON s.id = p.seller_id
       LEFT JOIN product_variants pv ON pv.product_id = p.id
       LEFT JOIN inventory_balances ib ON ib.variant_id = pv.id
       ${sellerId ? 'WHERE p.seller_id = ?' : ''}
       GROUP BY p.id
       ORDER BY p.created_at DESC`,
      sellerId ? [sellerId] : [],
    );
    return sendSuccess(res, rows);
  });

  router.post(
    '/seller/products/:id/variants',
    requireAuth,
    requireRoles('seller', 'admin'),
    asyncHandler((req, res) => {
      const product = db.get<{ id: string; seller_id: string }>('SELECT id, seller_id FROM products WHERE id = ?', [
        req.params.id,
      ]);
      if (!product) throw Errors.notFound('Product not found');
      if (req.user!.role !== 'admin' && product.seller_id !== resolveSellerId(req.user!)) {
        throw Errors.forbidden('You do not own this product');
      }
      const body = z
        .object({
          sku: z.string().min(3).max(64),
          title: z.string().min(1).max(100),
          priceCents: z.number().int().positive(),
          initialStock: z.number().int().min(0).default(0),
          safetyStock: z.number().int().min(0).default(2),
        })
        .parse(req.body);
      const variantId = newId();
      const ts = nowIso();
      db.withTransaction(() => {
        db.run(
          `INSERT INTO product_variants (id, product_id, sku, title, price_cents, currency, weight_grams, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'USD', 300, 1, ?, ?)`,
          [variantId, product.id, body.sku.trim().toUpperCase(), sanitizePlainText(body.title, 100), body.priceCents, ts, ts],
        );
        const wh = db.get<{ id: string }>('SELECT id FROM warehouses WHERE seller_id = ? LIMIT 1', [product.seller_id]);
        if (wh) {
          db.run(
            `INSERT INTO inventory_balances (id, variant_id, warehouse_id, on_hand_qty, reserved_qty, safety_stock, version, updated_at)
             VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
            [newId(), variantId, wh.id, body.initialStock, body.safetyStock, ts],
          );
          if (body.initialStock > 0) {
            db.run(
              `INSERT INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
                reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
               VALUES (?, ?, ?, 'restock', ?, 0, 'variant_create', ?, ?, ?, 'Initial variant stock', ?)`,
              [newId(), variantId, wh.id, body.initialStock, product.id, `init-var-${variantId}`, req.user!.id, ts],
            );
          }
        }
      });
      return sendSuccess(res, { id: variantId, sku: body.sku.trim().toUpperCase() }, 201);
    }),
  );

  router.post(
    '/seller/products',
    requireAuth,
    requireRoles('seller', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          categoryId: z.string().min(1),
          title: z.string().min(3).max(160),
          description: z.string().min(10).max(2000),
          brand: z.string().min(1).max(80).default('Generic'),
          status: z.enum(['draft', 'active', 'archived']).default('active'),
          imageUrl: z.string().url().optional(),
          initialSku: z
            .object({
              sku: z.string().min(3).max(64),
              title: z.string().min(1).max(100).default('Standard'),
              priceCents: z.number().int().positive(),
              initialStock: z.number().int().min(0).default(0),
            })
            .optional(),
        })
        .parse(req.body);

      const sellerId = req.user!.role === 'admin' && req.body.sellerId
        ? String(req.body.sellerId)
        : resolveSellerId(req.user!);
      const seller = db.get<{ id: string; status: string }>('SELECT id, status FROM sellers WHERE id = ?', [sellerId]);
      if (!seller) throw Errors.notFound('Seller not found');
      if (body.status === 'active' && seller.status !== 'approved') {
        throw Errors.forbidden('Only approved sellers can publish active products', 'SELLER_NOT_APPROVED');
      }

      const productId = newId();
      const slug = `${slugify(body.title)}-${productId.slice(0, 6)}`;
      const ts = nowIso();

      db.withTransaction(() => {
        db.run(
          `INSERT INTO products (id, seller_id, category_id, slug, title, description, brand, status, image_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [productId, sellerId, body.categoryId, slug, body.title, body.description, body.brand, body.status, body.imageUrl ?? null, ts, ts],
        );
        if (body.initialSku) {
          const variantId = newId();
          db.run(
            `INSERT INTO product_variants (id, product_id, sku, title, price_cents, currency, weight_grams, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'USD', 300, 1, ?, ?)`,
            [variantId, productId, body.initialSku.sku, body.initialSku.title, body.initialSku.priceCents, ts, ts],
          );
          const wh = db.get<{ id: string }>('SELECT id FROM warehouses WHERE seller_id = ? LIMIT 1', [sellerId]);
          if (wh) {
            db.run(
              `INSERT INTO inventory_balances (id, variant_id, warehouse_id, on_hand_qty, reserved_qty, safety_stock, version, updated_at)
               VALUES (?, ?, ?, ?, 0, 2, 1, ?)`,
              [newId(), variantId, wh.id, body.initialSku.initialStock, ts],
            );
            db.run(
              `INSERT INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
                reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
               VALUES (?, ?, ?, 'restock', ?, 0, 'product_create', ?, ?, ?, 'Initial SKU stock', ?)`,
              [newId(), variantId, wh.id, body.initialSku.initialStock, productId, `init-${variantId}`, req.user!.id, ts],
            );
          }
        }
      });

      return sendSuccess(res, { id: productId, slug, status: body.status }, 201);
    }),
  );

  router.patch(
    '/seller/products/:id',
    requireAuth,
    requireRoles('seller', 'admin'),
    asyncHandler((req, res) => {
      const product = db.get<{ id: string; seller_id: string }>('SELECT id, seller_id FROM products WHERE id = ?', [
        req.params.id,
      ]);
      if (!product) throw Errors.notFound('Product not found');
      if (req.user!.role !== 'admin' && product.seller_id !== resolveSellerId(req.user!)) {
        throw Errors.forbidden('You do not own this product');
      }
      const body = z
        .object({
          title: z.string().min(3).max(160).optional(),
          description: z.string().min(10).max(2000).optional(),
          status: z.enum(['draft', 'active', 'archived']).optional(),
        })
        .parse(req.body);
      db.run(
        `UPDATE products
         SET title = COALESCE(?, title),
             description = COALESCE(?, description),
             status = COALESCE(?, status),
             version = version + 1,
             updated_at = ?
         WHERE id = ?`,
        [body.title ?? null, body.description ?? null, body.status ?? null, nowIso(), product.id],
      );
      return sendSuccess(res, { id: product.id, updated: true });
    }),
  );

  router.post(
    '/seller/uploads/image',
    requireAuth,
    requireRoles('seller', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          mimeType: z.string(),
          contentBase64: z.string().min(8),
        })
        .parse(req.body);
      const buffer = Buffer.from(body.contentBase64, 'base64');
      const saved = saveSafeImageUpload(config.uploadStorageDir, buffer, body.mimeType, config.uploadMaxBytes);
      return sendSuccess(res, { fileName: saved.fileName, sizeBytes: saved.sizeBytes }, 201);
    }),
  );

  router.get('/seller/inventory', requireAuth, requireRoles('seller', 'warehouse_operator', 'admin'), (req, res) => {
    const isSeller = req.user!.role === 'seller';
    const sellerId = isSeller ? resolveSellerId(req.user!) : null;
    const rows = db.all(
      `SELECT ib.id, ib.variant_id AS variantId, ib.warehouse_id AS warehouseId,
              w.code AS warehouseCode, pv.sku, pv.title AS variantTitle,
              p.id AS productId, p.title AS productTitle, p.seller_id AS sellerId,
              pv.price_cents AS priceCents,
              ib.on_hand_qty AS onHandQty, ib.reserved_qty AS reservedQty,
              (ib.on_hand_qty - ib.reserved_qty) AS availableQty,
              ib.safety_stock AS safetyStock
       FROM inventory_balances ib
       JOIN product_variants pv ON pv.id = ib.variant_id
       JOIN products p ON p.id = pv.product_id
       JOIN warehouses w ON w.id = ib.warehouse_id
       ${sellerId ? 'WHERE p.seller_id = ?' : ''}
       ORDER BY (ib.on_hand_qty - ib.reserved_qty) ASC`,
      sellerId ? [sellerId] : [],
    );
    return sendSuccess(res, rows);
  });

  router.get('/seller/orders', requireAuth, requireRoles('seller', 'admin'), (req, res) => {
    const sellerId = req.user!.role === 'admin' && typeof req.query.sellerId === 'string'
      ? req.query.sellerId
      : resolveSellerId(req.user!);
    const rows = db.all(
      `SELECT oi.id AS orderItemId, oi.order_id AS orderId, o.order_number AS orderNumber,
              o.status AS orderStatus, oi.sku, oi.title_snapshot AS title,
              oi.qty, oi.fulfilled_qty AS fulfilledQty, oi.unit_price_cents AS unitPriceCents,
              oi.line_total_cents AS lineTotalCents, oi.fulfillment_status AS fulfillmentStatus,
              o.created_at AS createdAt
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.seller_id = ?
       ORDER BY o.created_at DESC`,
      [sellerId],
    );
    return sendSuccess(res, rows);
  });

  router.get('/seller/commissions', requireAuth, requireRoles('seller', 'admin'), (req, res) => {
    const sellerId = req.user!.role === 'admin' && typeof req.query.sellerId === 'string'
      ? req.query.sellerId
      : resolveSellerId(req.user!);
    const rows = db.all(
      `SELECT id, order_id AS orderId, order_item_id AS orderItemId, gross_cents AS grossCents,
              commission_rate_bps AS commissionRateBps, commission_cents AS commissionCents,
              net_payout_cents AS netPayoutCents, status, created_at AS createdAt
       FROM commissions WHERE seller_id = ? ORDER BY created_at DESC`,
      [sellerId],
    );
    return sendSuccess(res, rows);
  });

  // ---------------------------------------------------------------------------
  // 5. Inventory Management & Reservations (Assessment 07)
  // ---------------------------------------------------------------------------
  router.post(
    '/inventory/adjust',
    requireAuth,
    requireRoles('seller', 'warehouse_operator', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          variantId: z.string().min(1),
          warehouseId: z.string().min(1),
          deltaOnHand: z.number().int().min(-10000).max(10000),
          movementType: z.enum(['restock', 'adjustment', 'return_restock', 'damage']).default('restock'),
          reason: z.string().min(3).max(200),
          idempotencyKey: z.string().min(4).max(128).optional(),
        })
        .parse(req.body);

      if (req.user!.role === 'seller') {
        const owns = db.get(
          `SELECT p.id FROM product_variants pv JOIN products p ON p.id = pv.product_id
           WHERE pv.id = ? AND p.seller_id = ?`,
          [body.variantId, resolveSellerId(req.user!)],
        );
        if (!owns) throw Errors.forbidden('You can only adjust stock for your own SKUs');
      }

      const key = (req.headers['idempotency-key'] as string) || body.idempotencyKey || newId();
      const result = inventory.adjustStock({
        variantId: body.variantId,
        warehouseId: body.warehouseId,
        deltaOnHand: body.deltaOnHand,
        movementType: body.movementType,
        referenceType: 'manual_adjustment',
        referenceId: req.user!.id,
        idempotencyKey: key,
        actorId: req.user!.id,
        reason: body.reason,
      });
      return sendSuccess(res, result);
    }),
  );

  router.get('/inventory/ledger/:variantId', requireAuth, requireRoles('seller', 'warehouse_operator', 'admin'), (req, res) => {
    if (req.user!.role === 'seller') {
      const owns = db.get(
        `SELECT p.id FROM product_variants pv JOIN products p ON p.id = pv.product_id
         WHERE pv.id = ? AND p.seller_id = ?`,
        [req.params.variantId, resolveSellerId(req.user!)],
      );
      if (!owns) throw Errors.forbidden('You can only view stock ledger entries for your own SKUs');
    }
    const rows = db.all(
      `SELECT id, variant_id AS variantId, warehouse_id AS warehouseId, movement_type AS movementType,
              delta_on_hand AS deltaOnHand, delta_reserved AS deltaReserved,
              reference_type AS referenceType, reference_id AS referenceId,
              idempotency_key AS idempotencyKey, reason, created_at AS createdAt
       FROM stock_ledger WHERE variant_id = ? ORDER BY created_at DESC LIMIT 100`,
      [req.params.variantId],
    );
    return sendSuccess(res, rows);
  });

  router.post(
    '/inventory/reserve',
    requireAuth,
    asyncHandler((req, res) => {
      const body = z
        .object({
          variantId: z.string().min(1),
          qty: z.number().int().min(1).max(20),
          ttlSeconds: z.number().int().min(1).max(3600).optional(),
        })
        .parse(req.body);
      const idempotencyKey = (req.headers['idempotency-key'] as string) || `resv-${req.user!.id}-${newId()}`;
      try {
        const result = inventory.reserveStock({
          variantId: body.variantId,
          userId: req.user!.id,
          qty: body.qty,
          ttlSeconds: body.ttlSeconds ?? config.reservationTtlSeconds,
          idempotencyKey,
        });
        return sendSuccess(res, result, result.deduplicated ? 200 : 201);
      } catch (err) {
        if ((err as { code?: string }).code === 'INSUFFICIENT_STOCK') {
          metrics.oversellPreventedTotal += 1;
        }
        throw err;
      }
    }),
  );

  router.post('/inventory/sweep-expired', requireAuth, requireRoles('warehouse_operator', 'admin'), (_req, res) => {
    const released = inventory.sweepExpiredReservations();
    metrics.reservationsExpiredTotal += released;
    return sendSuccess(res, { releasedCount: released });
  });

  // ---------------------------------------------------------------------------
  // 6. Cart & Checkout
  // ---------------------------------------------------------------------------
  function getOrCreateCartId(userId: string): string {
    const existing = db.get<{ id: string }>('SELECT id FROM carts WHERE user_id = ?', [userId]);
    if (existing) return existing.id;
    const id = newId();
    db.run('INSERT INTO carts (id, user_id, updated_at) VALUES (?, ?, ?)', [id, userId, nowIso()]);
    return id;
  }

  router.get('/cart', requireAuth, (req, res) => {
    const cartId = getOrCreateCartId(req.user!.id);
    const items = db.all<{
      variantId: string;
      qty: number;
      sku: string;
      variantTitle: string;
      productId: string;
      productTitle: string;
      productSlug: string;
      sellerName: string;
      priceCents: number;
      imageUrl: string | null;
      availableQty: number;
    }>(
      `SELECT ci.variant_id AS variantId, ci.qty, pv.sku, pv.title AS variantTitle,
              p.id AS productId, p.title AS productTitle, p.slug AS productSlug,
              s.business_name AS sellerName, pv.price_cents AS priceCents, p.image_url AS imageUrl,
              COALESCE((SELECT SUM(ib.on_hand_qty - ib.reserved_qty) FROM inventory_balances ib WHERE ib.variant_id = pv.id), 0) AS availableQty
       FROM cart_items ci
       JOIN product_variants pv ON pv.id = ci.variant_id
       JOIN products p ON p.id = pv.product_id
       JOIN sellers s ON s.id = p.seller_id
       WHERE ci.cart_id = ?`,
      [cartId],
    );
    const subtotalCents = items.reduce((s, i) => s + i.priceCents * i.qty, 0);
    return sendSuccess(res, { items, subtotalCents });
  });

  router.post('/cart/items', requireAuth, (req, res) => {
    const body = z
      .object({
        variantId: z.string().min(1),
        qty: z.number().int().min(1).max(50).default(1),
      })
      .parse(req.body);
    const avail = inventory.getAvailableQty(body.variantId);
    if (avail < body.qty) {
      throw Errors.conflict(`Only ${avail} units currently available`, 'INSUFFICIENT_STOCK');
    }
    const cartId = getOrCreateCartId(req.user!.id);
    const ts = nowIso();
    const existing = db.get<{ id: string; qty: number }>(
      'SELECT id, qty FROM cart_items WHERE cart_id = ? AND variant_id = ?',
      [cartId, body.variantId],
    );
    if (existing) {
      const nextQty = Math.min(50, existing.qty + body.qty);
      if (nextQty > avail) {
        throw Errors.conflict(`Only ${avail} units currently available`, 'INSUFFICIENT_STOCK');
      }
      db.run('UPDATE cart_items SET qty = ?, updated_at = ? WHERE id = ?', [nextQty, ts, existing.id]);
    } else {
      db.run(
        'INSERT INTO cart_items (id, cart_id, variant_id, qty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [newId(), cartId, body.variantId, body.qty, ts, ts],
      );
    }
    return sendSuccess(res, { variantId: body.variantId, added: true }, 201);
  });

  router.patch('/cart/items/:variantId', requireAuth, (req, res) => {
    const { qty } = z.object({ qty: z.number().int().min(1).max(50) }).parse(req.body);
    const avail = inventory.getAvailableQty(req.params.variantId);
    if (avail < qty) {
      throw Errors.conflict(`Only ${avail} units currently available`, 'INSUFFICIENT_STOCK');
    }
    const cartId = getOrCreateCartId(req.user!.id);
    const updated = db.run(
      'UPDATE cart_items SET qty = ?, updated_at = ? WHERE cart_id = ? AND variant_id = ?',
      [qty, nowIso(), cartId, req.params.variantId],
    );
    if (updated.changes === 0) throw Errors.notFound('Cart item not found');
    return sendSuccess(res, { variantId: req.params.variantId, qty });
  });

  router.delete('/cart/items/:variantId', requireAuth, (req, res) => {
    const cartId = getOrCreateCartId(req.user!.id);
    db.run('DELETE FROM cart_items WHERE cart_id = ? AND variant_id = ?', [cartId, req.params.variantId]);
    return sendSuccess(res, { removed: true });
  });

  const checkoutSchema = z.object({
    items: z
      .array(z.object({ variantId: z.string().min(1), qty: z.number().int().min(1).max(50) }))
      .optional(),
    promotionCode: z.string().max(40).optional().nullable(),
    shippingAddress: z.object({
      fullName: z.string().min(2).max(120),
      line1: z.string().min(3).max(200),
      city: z.string().min(2).max(100),
      state: z.string().min(2).max(60),
      postalCode: z.string().min(3).max(20),
      country: z.string().min(2).max(60).default('US'),
    }),
  });

  router.post(
    '/checkout',
    requireAuth,
    asyncHandler((req, res) => {
      const body = checkoutSchema.parse(req.body);
      const idempotencyKey =
        (req.headers['idempotency-key'] as string)?.trim() || `ord-${req.user!.id}-${newId()}`;
      try {
        const order = checkout.createOrderFromItems({
          user: req.user!,
          items: body.items,
          shippingAddress: body.shippingAddress,
          promotionCode: body.promotionCode,
          idempotencyKey,
          correlationId: req.requestId,
        });
        if (!order.deduplicated) metrics.checkoutsTotal += 1;
        return sendSuccess(res, order, order.deduplicated ? 200 : 201);
      } catch (err) {
        if ((err as { code?: string }).code === 'INSUFFICIENT_STOCK') {
          metrics.oversellPreventedTotal += 1;
        }
        throw err;
      }
    }),
  );

  // ---------------------------------------------------------------------------
  // 7. Orders, Partial Fulfillment, Shipments, Returns & Refunds
  // ---------------------------------------------------------------------------
  router.get('/orders', requireAuth, (req, res) => {
    const isStaff = req.user!.role === 'admin' || req.user!.role === 'support_agent' || req.user!.role === 'warehouse_operator';
    const rows = isStaff
      ? db.all(
          `SELECT id, order_number AS orderNumber, customer_id AS customerId, status, currency,
                  subtotal_cents AS subtotalCents, discount_cents AS discountCents,
                  shipping_cents AS shippingCents, tax_cents AS taxCents, total_cents AS totalCents,
                  promotion_code AS promotionCode, created_at AS createdAt
           FROM orders ORDER BY created_at DESC LIMIT 100`,
        )
      : db.all(
          `SELECT id, order_number AS orderNumber, customer_id AS customerId, status, currency,
                  subtotal_cents AS subtotalCents, discount_cents AS discountCents,
                  shipping_cents AS shippingCents, tax_cents AS taxCents, total_cents AS totalCents,
                  promotion_code AS promotionCode, created_at AS createdAt
           FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100`,
          [req.user!.id],
        );
    return sendSuccess(res, rows);
  });

  router.get('/orders/:id', requireAuth, (req, res) => {
    const order = db.get<{
      id: string;
      order_number: string;
      customer_id: string;
      status: string;
      currency: string;
      subtotal_cents: number;
      discount_cents: number;
      shipping_cents: number;
      tax_cents: number;
      total_cents: number;
      promotion_code: string | null;
      shipping_address_json: string;
      created_at: string;
    }>('SELECT * FROM orders WHERE id = ? OR order_number = ?', [req.params.id, req.params.id]);
    if (!order) throw Errors.notFound('Order not found');

    const isStaff = ['admin', 'support_agent', 'warehouse_operator'].includes(req.user!.role);
    const isOwner = order.customer_id === req.user!.id;
    let isOrderSeller = false;
    if (req.user!.role === 'seller') {
      const sid = resolveSellerId(req.user!);
      const match = db.get('SELECT id FROM order_items WHERE order_id = ? AND seller_id = ? LIMIT 1', [order.id, sid]);
      isOrderSeller = Boolean(match);
    }
    if (!isStaff && !isOwner && !isOrderSeller) {
      throw Errors.forbidden('You are not authorized to view this order');
    }

    const items = db.all(
      `SELECT id, seller_id AS sellerId, product_id AS productId, variant_id AS variantId,
              sku, title_snapshot AS title, unit_price_cents AS unitPriceCents, qty,
              fulfilled_qty AS fulfilledQty, refunded_qty AS refundedQty,
              line_total_cents AS lineTotalCents, fulfillment_status AS fulfillmentStatus
       FROM order_items WHERE order_id = ? ${!isStaff && !isOwner && isOrderSeller ? 'AND seller_id = ?' : ''}`,
      !isStaff && !isOwner && isOrderSeller ? [order.id, resolveSellerId(req.user!)] : [order.id],
    );
    const payments = db.all(
      `SELECT id, provider, provider_payment_id AS providerPaymentId, amount_cents AS amountCents, status
       FROM payments WHERE order_id = ?`,
      [order.id],
    );
    const shipments = db.all(
      `SELECT id, seller_id AS sellerId, carrier, tracking_number AS trackingNumber, status, last_callback_error AS lastError
       FROM shipments WHERE order_id = ?`,
      [order.id],
    );
    const refunds = db.all(
      `SELECT id, amount_cents AS amountCents, status, reason, created_at AS createdAt
       FROM refunds WHERE order_id = ?`,
      [order.id],
    );
    return sendSuccess(res, {
      id: order.id,
      orderNumber: order.order_number,
      status: order.status,
      currency: order.currency,
      subtotalCents: order.subtotal_cents,
      discountCents: order.discount_cents,
      shippingCents: order.shipping_cents,
      taxCents: order.tax_cents,
      totalCents: order.total_cents,
      promotionCode: order.promotion_code,
      shippingAddress: JSON.parse(order.shipping_address_json),
      createdAt: order.created_at,
      items,
      payments,
      shipments,
      refunds,
    });
  });

  // Partial fulfillment endpoint (Assessment 12)
  router.post(
    '/orders/:id/fulfill',
    requireAuth,
    requireRoles('seller', 'warehouse_operator', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          orderItemId: z.string().min(1),
          qtyToFulfill: z.number().int().positive(),
        })
        .parse(req.body);

      return db.withTransaction(() => {
        const order = db.get<{ id: string; status: string }>('SELECT id, status FROM orders WHERE id = ?', [
          req.params.id,
        ]);
        if (!order) throw Errors.notFound('Order not found');
        if (!['paid', 'partially_fulfilled'].includes(order.status)) {
          throw Errors.unprocessable(`Cannot fulfill order in status '${order.status}'`);
        }

        const item = db.get<{
          id: string;
          seller_id: string;
          qty: number;
          fulfilled_qty: number;
        }>('SELECT id, seller_id, qty, fulfilled_qty FROM order_items WHERE id = ? AND order_id = ?', [
          body.orderItemId,
          order.id,
        ]);
        if (!item) throw Errors.notFound('Order item not found');
        if (req.user!.role === 'seller' && item.seller_id !== resolveSellerId(req.user!)) {
          throw Errors.forbidden('Cannot fulfill another seller item');
        }
        const nextFulfilled = item.fulfilled_qty + body.qtyToFulfill;
        if (nextFulfilled > item.qty) {
          throw Errors.badRequest('Cannot fulfill more units than ordered');
        }
        db.run(
          `UPDATE order_items SET fulfilled_qty = ?, fulfillment_status = ? WHERE id = ?`,
          [nextFulfilled, nextFulfilled === item.qty ? 'packed' : 'pending', item.id],
        );

        const allItems = db.all<{ qty: number; fulfilled_qty: number }>(
          'SELECT qty, fulfilled_qty FROM order_items WHERE order_id = ?',
          [order.id],
        );
        const allFulfilled = allItems.every((i) => i.fulfilled_qty >= i.qty);
        const nextOrderStatus = allFulfilled ? 'fulfilled' : 'partially_fulfilled';
        db.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', [nextOrderStatus, nowIso(), order.id]);
        return sendSuccess(res, { orderId: order.id, orderStatus: nextOrderStatus, fulfilledQty: nextFulfilled });
      });
    }),
  );

  router.post(
    '/orders/:id/shipments',
    requireAuth,
    requireRoles('seller', 'warehouse_operator', 'admin'),
    asyncHandler((req, res) => {
      const order = db.get<{ id: string; status: string }>('SELECT id, status FROM orders WHERE id = ?', [
        req.params.id,
      ]);
      if (!order) throw Errors.notFound('Order not found');
      const sellerId = req.user!.role === 'seller'
        ? resolveSellerId(req.user!)
        : String(req.body.sellerId || db.get<{ seller_id: string }>('SELECT seller_id FROM order_items WHERE order_id = ? LIMIT 1', [order.id])?.seller_id || '');
      if (!sellerId) throw Errors.badRequest('Seller ID required to create shipment');
      if (req.user!.role === 'seller') {
        const owns = db.get('SELECT id FROM order_items WHERE order_id = ? AND seller_id = ? LIMIT 1', [order.id, sellerId]);
        if (!owns) throw Errors.forbidden('Cannot create shipment for another seller order');
      }

      const id = newId();
      const tracking = `MX-${id.slice(0, 10).toUpperCase()}`;
      const ts = nowIso();
      db.run(
        `INSERT INTO shipments (id, order_id, seller_id, provider, provider_shipment_id, tracking_number, carrier, status, created_at, updated_at)
         VALUES (?, ?, ?, 'shipping_sandbox', ?, ?, 'MarketExpress', 'label_created', ?, ?)`,
        [id, order.id, sellerId, `shp_sbx_${id.slice(0, 10)}`, tracking, ts, ts],
      );
      db.run(
        `UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ? AND status IN ('paid','fulfilled','partially_fulfilled')`,
        [ts, order.id],
      );
      return sendSuccess(res, { id, trackingNumber: tracking, status: 'label_created' }, 201);
    }),
  );

  router.post(
    '/orders/:id/returns',
    requireAuth,
    asyncHandler((req, res) => {
      const body = z
        .object({
          orderItemId: z.string().min(1),
          qty: z.number().int().positive(),
          reason: z.string().min(5).max(300),
        })
        .parse(req.body);
      const order = db.get<{ id: string; customer_id: string; status: string }>(
        'SELECT id, customer_id, status FROM orders WHERE id = ?',
        [req.params.id],
      );
      if (!order) throw Errors.notFound('Order not found');
      if (order.customer_id !== req.user!.id && req.user!.role !== 'admin') {
        throw Errors.forbidden('You can only request returns for your own orders');
      }
      const item = db.get<{ id: string; seller_id: string; qty: number }>(
        'SELECT id, seller_id, qty FROM order_items WHERE id = ? AND order_id = ?',
        [body.orderItemId, order.id],
      );
      if (!item || body.qty > item.qty) {
        throw Errors.badRequest('Invalid order item or return quantity');
      }
      const returnId = newId();
      const ts = nowIso();
      db.run(
        `INSERT INTO returns (id, order_id, order_item_id, customer_id, seller_id, qty, reason, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`,
        [returnId, order.id, item.id, order.customer_id, item.seller_id, body.qty, sanitizePlainText(body.reason, 300), ts, ts],
      );
      return sendSuccess(res, { id: returnId, status: 'requested' }, 201);
    }),
  );

  router.post(
    '/orders/:id/refunds',
    requireAuth,
    requireRoles('support_agent', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          amountCents: z.number().int().positive(),
          reason: z.string().min(4).max(240),
          returnId: z.string().optional().nullable(),
        })
        .parse(req.body);
      const idempotencyKey = (req.headers['idempotency-key'] as string)?.trim() || `ref-${req.params.id}-${newId()}`;
      const result = integrations.issueRefund({
        orderId: req.params.id,
        amountCents: body.amountCents,
        reason: body.reason,
        returnId: body.returnId ?? null,
        idempotencyKey,
        actor: req.user!,
        correlationId: req.requestId,
      });
      return sendSuccess(res, result, result.deduplicated ? 200 : 201);
    }),
  );

  // ---------------------------------------------------------------------------
  // 8. Third-Party Webhooks (HMAC verified + deduplicated)
  // ---------------------------------------------------------------------------
  const paymentWebhookSchema = z.object({
    eventId: z.string().min(3).max(128),
    eventType: z.enum(['payment.captured', 'payment.failed']),
    orderId: z.string().min(1),
    providerPaymentId: z.string().min(1),
    amountCents: z.number().int().positive(),
    failureReason: z.string().optional(),
  });

  router.post(
    '/webhooks/payments',
    asyncHandler((req, res) => {
      const payload = paymentWebhookSchema.parse(req.body);
      const rawBody = req.rawBody ?? JSON.stringify(req.body);
      const sig = req.headers['x-webhook-signature'] as string | undefined;
      const result = integrations.handlePaymentWebhook({
        rawBody,
        signature: sig,
        payload,
        correlationId: req.requestId,
      });
      return sendSuccess(res, result);
    }),
  );

  const shippingWebhookSchema = z.object({
    eventId: z.string().min(3).max(128),
    shipmentId: z.string().min(1),
    status: z.enum(['picked_up', 'in_transit', 'delivered', 'failed']),
    errorMessage: z.string().optional(),
  });

  router.post(
    '/webhooks/shipping',
    asyncHandler((req, res) => {
      const payload = shippingWebhookSchema.parse(req.body);
      const rawBody = req.rawBody ?? JSON.stringify(req.body);
      const sig = req.headers['x-webhook-signature'] as string | undefined;
      const result = integrations.handleShippingWebhook({
        rawBody,
        signature: sig,
        payload,
        correlationId: req.requestId,
      });
      return sendSuccess(res, result);
    }),
  );

  // ---------------------------------------------------------------------------
  // 9. Admin Operations, Settlements, Jobs & Audit Logs
  // ---------------------------------------------------------------------------
  router.get('/admin/overview', requireAuth, requireRoles('admin', 'support_agent'), (_req, res) => {
    const totals = {
      users: db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c ?? 0,
      sellers: db.get<{ c: number }>('SELECT COUNT(*) AS c FROM sellers')?.c ?? 0,
      pendingSellers: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM sellers WHERE status IN ('pending','under_review')")?.c ?? 0,
      products: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM products WHERE status = 'active'")?.c ?? 0,
      orders: db.get<{ c: number }>('SELECT COUNT(*) AS c FROM orders')?.c ?? 0,
      gmvCents: db.get<{ s: number }>("SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders WHERE status NOT IN ('cancelled','refunded')")?.s ?? 0,
      commissionCents: db.get<{ s: number }>('SELECT COALESCE(SUM(commission_cents), 0) AS s FROM commissions')?.s ?? 0,
      openReturns: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM returns WHERE status = 'requested'")?.c ?? 0,
      activeReservations: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM inventory_reservations WHERE status = 'active'")?.c ?? 0,
      lowStockSkus: db.get<{ c: number }>('SELECT COUNT(*) AS c FROM inventory_balances WHERE (on_hand_qty - reserved_qty) <= safety_stock')?.c ?? 0,
      pendingJobs: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM job_queue WHERE status = 'pending'")?.c ?? 0,
      webhooksProcessed: metrics.webhooksProcessedTotal,
      webhooksDuplicate: metrics.webhooksDuplicateTotal,
      oversellPrevented: metrics.oversellPreventedTotal,
    };
    return sendSuccess(res, totals);
  });

  router.get('/admin/sellers', requireAuth, requireRoles('admin'), (_req, res) => {
    const rows = db.all(
      `SELECT id, business_name AS businessName, slug, support_email AS supportEmail,
              commission_rate_bps AS commissionRateBps, status, created_at AS createdAt
       FROM sellers ORDER BY created_at DESC`,
    );
    return sendSuccess(res, rows);
  });

  router.post(
    '/admin/sellers/:id/decision',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          status: z.enum(['approved', 'suspended', 'rejected']),
          note: z.string().min(2).max(240).default('Reviewed by admin'),
        })
        .parse(req.body);
      const seller = db.get<{ id: string; status: string; support_email: string; business_name: string }>(
        'SELECT id, status, support_email, business_name FROM sellers WHERE id = ?',
        [req.params.id],
      );
      if (!seller) throw Errors.notFound('Seller not found');
      const ts = nowIso();
      db.withTransaction(() => {
        db.run(
          `UPDATE sellers SET status = ?, kyc_notes = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?`,
          [body.status, body.note, req.user!.id, body.status === 'approved' ? ts : null, ts, seller.id],
        );
        db.run(
          `INSERT INTO seller_onboarding_events (id, seller_id, actor_id, from_status, to_status, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [newId(), seller.id, req.user!.id, seller.status, body.status, body.note, ts],
        );
        writeAuditLog(db, {
          correlationId: req.requestId,
          actor: req.user,
          action: `seller.${body.status}`,
          entityType: 'seller',
          entityId: seller.id,
          metadata: { note: body.note },
        });
      });
      sendSandboxEmail(
        db,
        seller.support_email,
        `MarketSphere seller application ${body.status}`,
        'seller_decision',
        { businessName: seller.business_name, status: body.status },
        `email-seller-${seller.id}-${body.status}-${Date.now()}`,
      );
      return sendSuccess(res, { id: seller.id, status: body.status });
    }),
  );

  router.post(
    '/admin/settlements/generate',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const { sellerId } = z.object({ sellerId: z.string().min(1) }).parse(req.body);
      const accrued = db.all<{ id: string; gross_cents: number; commission_cents: number; net_payout_cents: number }>(
        `SELECT id, gross_cents, commission_cents, net_payout_cents FROM commissions WHERE seller_id = ? AND status = 'accrued'`,
        [sellerId],
      );
      if (accrued.length === 0) {
        return sendSuccess(res, { generated: false, message: 'No accrued commissions to settle' });
      }
      const gross = accrued.reduce((s, c) => s + c.gross_cents, 0);
      const comm = accrued.reduce((s, c) => s + c.commission_cents, 0);
      const net = accrued.reduce((s, c) => s + c.net_payout_cents, 0);
      const id = newId();
      const ts = nowIso();
      db.withTransaction(() => {
        db.run(
          `INSERT INTO settlements (id, seller_id, period_start, period_end, gross_cents, commission_cents, refund_deductions_cents, net_payout_cents, status, idempotency_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'approved', ?, ?)`,
          [id, sellerId, ts, ts, gross, comm, net, `settle-${sellerId}-${id}`, ts],
        );
        for (const c of accrued) {
          db.run(`UPDATE commissions SET status = 'settled' WHERE id = ?`, [c.id]);
        }
      });
      return sendSuccess(res, { id, sellerId, grossCents: gross, commissionCents: comm, netPayoutCents: net, status: 'approved' }, 201);
    }),
  );

  router.get('/admin/settlements', requireAuth, requireRoles('admin', 'seller'), (req, res) => {
    const isSeller = req.user!.role === 'seller';
    const rows = isSeller
      ? db.all('SELECT * FROM settlements WHERE seller_id = ? ORDER BY created_at DESC', [resolveSellerId(req.user!)])
      : db.all('SELECT * FROM settlements ORDER BY created_at DESC');
    return sendSuccess(res, rows);
  });

  router.get('/admin/jobs', requireAuth, requireRoles('admin'), (_req, res) => {
    return sendSuccess(res, db.all('SELECT * FROM job_queue ORDER BY created_at DESC LIMIT 50'));
  });

  router.get('/admin/audit-logs', requireAuth, requireRoles('admin'), (_req, res) => {
    return sendSuccess(
      res,
      db.all('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100'),
    );
  });

  router.get('/admin/email-outbox', requireAuth, requireRoles('admin'), (_req, res) => {
    return sendSuccess(res, db.all('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 50'));
  });

  // ---------------------------------------------------------------------------
  // 10. Sandbox Payment & Shipping Triggers (execute genuine HMAC webhook flow)
  // ---------------------------------------------------------------------------
  router.post(
    '/orders/:id/pay-sandbox',
    requireAuth,
    asyncHandler((req, res) => {
      const { outcome } = z.object({ outcome: z.enum(['captured', 'failed']).default('captured') }).parse(req.body ?? {});
      const order = db.get<{ id: string; customer_id: string; total_cents: number; status: string }>(
        'SELECT id, customer_id, total_cents, status FROM orders WHERE id = ?',
        [req.params.id],
      );
      if (!order) throw Errors.notFound('Order not found');
      if (order.customer_id !== req.user!.id && req.user!.role !== 'admin') {
        throw Errors.forbidden('You can only pay for your own orders');
      }
      const payment = db.get<{ provider_payment_id: string }>(
        'SELECT provider_payment_id FROM payments WHERE order_id = ? LIMIT 1',
        [order.id],
      );
      if (!payment) throw Errors.notFound('Payment intent not found');

      const payload = {
        eventId: `sbx_${outcome}_${order.id}_${Date.now()}`,
        eventType: outcome === 'captured' ? ('payment.captured' as const) : ('payment.failed' as const),
        orderId: order.id,
        providerPaymentId: payment.provider_payment_id,
        amountCents: order.total_cents,
        failureReason: outcome === 'failed' ? 'Simulated sandbox card decline' : undefined,
      };
      const rawBody = JSON.stringify(payload);
      const signature = signHmacWebhook(rawBody, config.paymentWebhookSecret);
      const result = integrations.handlePaymentWebhook({
        rawBody,
        signature,
        payload,
        correlationId: req.requestId,
      });
      return sendSuccess(res, { ...result, eventId: payload.eventId });
    }),
  );

  router.post(
    '/shipments/:id/callback-sandbox',
    requireAuth,
    requireRoles('seller', 'warehouse_operator', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          status: z.enum(['picked_up', 'in_transit', 'delivered', 'failed']),
          errorMessage: z.string().max(200).optional(),
        })
        .parse(req.body);
      const shipment = db.get<{ id: string; seller_id: string }>('SELECT id, seller_id FROM shipments WHERE id = ?', [
        req.params.id,
      ]);
      if (!shipment) throw Errors.notFound('Shipment not found');
      if (req.user!.role === 'seller' && shipment.seller_id !== resolveSellerId(req.user!)) {
        throw Errors.forbidden('Cannot update another seller shipment');
      }
      const payload = {
        eventId: `shp_cb_${shipment.id}_${body.status}_${Date.now()}`,
        shipmentId: shipment.id,
        status: body.status,
        errorMessage: body.errorMessage,
      };
      const rawBody = JSON.stringify(payload);
      const signature = signHmacWebhook(rawBody, config.shippingWebhookSecret);
      const result = integrations.handleShippingWebhook({
        rawBody,
        signature,
        payload,
        correlationId: req.requestId,
      });
      return sendSuccess(res, result);
    }),
  );

  // ---------------------------------------------------------------------------
  // 11. Returns Listing & Decisions
  // ---------------------------------------------------------------------------
  router.get('/returns', requireAuth, (req, res) => {
    const role = req.user!.role;
    if (role === 'customer') {
      return sendSuccess(
        res,
        db.all(
          `SELECT r.*, o.order_number AS orderNumber, oi.sku, oi.title_snapshot AS itemTitle
           FROM returns r JOIN orders o ON o.id = r.order_id JOIN order_items oi ON oi.id = r.order_item_id
           WHERE r.customer_id = ? ORDER BY r.created_at DESC`,
          [req.user!.id],
        ),
      );
    }
    if (role === 'seller') {
      return sendSuccess(
        res,
        db.all(
          `SELECT r.*, o.order_number AS orderNumber, oi.sku, oi.title_snapshot AS itemTitle
           FROM returns r JOIN orders o ON o.id = r.order_id JOIN order_items oi ON oi.id = r.order_item_id
           WHERE r.seller_id = ? ORDER BY r.created_at DESC`,
          [resolveSellerId(req.user!)],
        ),
      );
    }
    return sendSuccess(
      res,
      db.all(
        `SELECT r.*, o.order_number AS orderNumber, oi.sku, oi.title_snapshot AS itemTitle
         FROM returns r JOIN orders o ON o.id = r.order_id JOIN order_items oi ON oi.id = r.order_item_id
         ORDER BY r.created_at DESC`,
      ),
    );
  });

  router.post(
    '/returns/:id/decision',
    requireAuth,
    requireRoles('seller', 'support_agent', 'admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          status: z.enum(['approved', 'rejected', 'received']),
          note: z.string().min(2).max(240).default('Reviewed'),
        })
        .parse(req.body);
      const ret = db.get<{ id: string; seller_id: string }>('SELECT id, seller_id FROM returns WHERE id = ?', [
        req.params.id,
      ]);
      if (!ret) throw Errors.notFound('Return request not found');
      if (req.user!.role === 'seller' && ret.seller_id !== resolveSellerId(req.user!)) {
        throw Errors.forbidden('Cannot decide another seller return');
      }
      db.run(
        'UPDATE returns SET status = ?, resolution_note = ?, updated_at = ? WHERE id = ?',
        [body.status, sanitizePlainText(body.note, 240), nowIso(), ret.id],
      );
      writeAuditLog(db, {
        correlationId: req.requestId,
        actor: req.user,
        action: `return.${body.status}`,
        entityType: 'return',
        entityId: ret.id,
        metadata: { note: body.note },
      });
      return sendSuccess(res, { id: ret.id, status: body.status });
    }),
  );

  // ---------------------------------------------------------------------------
  // 12. Admin Promotions Management, Settlement Payout & Job Recovery
  // ---------------------------------------------------------------------------
  router.get('/admin/promotions', requireAuth, requireRoles('admin', 'support_agent'), (_req, res) => {
    return sendSuccess(res, db.all('SELECT * FROM promotions ORDER BY starts_at DESC'));
  });

  router.post(
    '/admin/promotions',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const body = z
        .object({
          code: z.string().min(3).max(32),
          title: z.string().min(3).max(120),
          discountType: z.enum(['percentage', 'fixed']),
          discountValue: z.number().int().positive(),
          minSubtotalCents: z.number().int().min(0).default(0),
          maxDiscountCents: z.number().int().positive().nullable().optional(),
          usageLimit: z.number().int().positive().nullable().optional(),
          perUserLimit: z.number().int().positive().default(1),
        })
        .parse(req.body);
      const id = newId();
      const code = body.code.trim().toUpperCase();
      const starts = new Date(Date.now() - 60_000).toISOString();
      const ends = new Date(Date.now() + 365 * 86400_000).toISOString();
      db.run(
        `INSERT INTO promotions (id, code, title, discount_type, discount_value, min_subtotal_cents, max_discount_cents, usage_limit, per_user_limit, used_count, starts_at, ends_at, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1)`,
        [
          id,
          code,
          sanitizePlainText(body.title, 120),
          body.discountType,
          body.discountValue,
          body.minSubtotalCents,
          body.maxDiscountCents ?? null,
          body.usageLimit ?? null,
          body.perUserLimit,
          starts,
          ends,
        ],
      );
      return sendSuccess(res, { id, code }, 201);
    }),
  );

  router.patch(
    '/admin/promotions/:id',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
      const updated = db.run('UPDATE promotions SET is_active = ? WHERE id = ?', [isActive ? 1 : 0, req.params.id]);
      if (updated.changes === 0) throw Errors.notFound('Promotion not found');
      return sendSuccess(res, { id: req.params.id, isActive });
    }),
  );

  router.post(
    '/admin/settlements/:id/pay',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const s = db.get<{ id: string; status: string }>('SELECT id, status FROM settlements WHERE id = ?', [req.params.id]);
      if (!s) throw Errors.notFound('Settlement not found');
      const ts = nowIso();
      db.run(`UPDATE settlements SET status = 'paid', paid_at = ? WHERE id = ?`, [ts, s.id]);
      writeAuditLog(db, {
        correlationId: req.requestId,
        actor: req.user,
        action: 'settlement.paid',
        entityType: 'settlement',
        entityId: s.id,
      });
      return sendSuccess(res, { id: s.id, status: 'paid', paidAt: ts });
    }),
  );

  router.post(
    '/admin/jobs/:id/retry',
    requireAuth,
    requireRoles('admin'),
    asyncHandler((req, res) => {
      const job = db.get<{ id: string }>('SELECT id FROM job_queue WHERE id = ?', [req.params.id]);
      if (!job) throw Errors.notFound('Job not found');
      const ts = nowIso();
      db.run(
        `UPDATE job_queue SET status = 'pending', next_run_at = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
        [ts, ts, job.id],
      );
      return sendSuccess(res, { id: job.id, status: 'pending' });
    }),
  );

  return router;
}
