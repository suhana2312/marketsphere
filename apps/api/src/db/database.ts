import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';

// Node 22.5+/24 built-in synchronous SQLite engine (zero external native dependencies).
// Loaded via Node's built-in module getter so Vite/Vitest never tries to rewrite `node:sqlite`.
// In production/Docker mode with DB_DRIVER=postgres, apply database/migrations/*.sql to PostgreSQL 16 + pgvector.
const sqliteMod = (
  process as unknown as { getBuiltinModule: (id: string) => { DatabaseSync: typeof NodeDatabaseSync } }
).getBuiltinModule('node:sqlite');
const { DatabaseSync } = sqliteMod;

export type SqlParam = string | number | bigint | Uint8Array | null;

export class MarketDatabase {
  public readonly raw: NodeDatabaseSync;
  public readonly dbPath: string;
  private txDepth = 0;

  constructor(dbPath = ':memory:') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    this.raw.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
    }
    this.applySchema();
  }

  public all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): T[] {
    const stmt = this.raw.prepare(sql);
    return stmt.all(...params) as unknown as T[];
  }

  public get<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): T | undefined {
    const stmt = this.raw.prepare(sql);
    return stmt.get(...params) as unknown as T | undefined;
  }

  public run(sql: string, params: SqlParam[] = []): { changes: number; lastInsertRowid: number | bigint } {
    const stmt = this.raw.prepare(sql);
    const result = stmt.run(...params);
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  public exec(sql: string): void {
    this.raw.exec(sql);
  }

  /**
   * Executes a callback inside an atomic ACID transaction.
   * Uses BEGIN IMMEDIATE on the outermost transaction so concurrent checkout
   * reservations acquire the SQLite write lock before checking stock balances.
   * (PostgreSQL equivalent: BEGIN + SELECT ... FOR UPDATE on inventory_balances.)
   */
  public withTransaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const savepoint = `sp_${this.txDepth}`;
      this.raw.exec(`SAVEPOINT ${savepoint}`);
      this.txDepth += 1;
      try {
        const result = fn();
        this.raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (err) {
        this.raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.raw.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors if connection already reset
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  public ping(): boolean {
    const row = this.get<{ ok: number }>('SELECT 1 AS ok');
    return row?.ok === 1;
  }

  public close(): void {
    this.raw.close();
  }

  public applySchema(): void {
    this.raw.exec(`
      -- 001: Identity, Sessions, Sellers & Warehouses
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('customer','seller','warehouse_operator','support_agent','admin')),
        tenant_id TEXT NOT NULL DEFAULT 'platform',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        family_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        replaced_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

      CREATE TABLE IF NOT EXISTS sellers (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
        business_name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        tax_id_masked TEXT,
        support_email TEXT NOT NULL,
        commission_rate_bps INTEGER NOT NULL DEFAULT 1200 CHECK (commission_rate_bps BETWEEN 0 AND 5000),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','under_review','approved','suspended','rejected')),
        kyc_notes TEXT,
        approved_by TEXT REFERENCES users(id),
        approved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sellers_status ON sellers(status);

      CREATE TABLE IF NOT EXISTS seller_onboarding_events (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
        actor_id TEXT,
        from_status TEXT,
        to_status TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        region TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- 002: Catalog, Variants/SKUs, Inventory & Stock Ledger
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        parent_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
        category_id TEXT NOT NULL REFERENCES categories(id),
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT 'Generic',
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
        rating_avg REAL NOT NULL DEFAULT 0.0 CHECK (rating_avg BETWEEN 0 AND 5),
        review_count INTEGER NOT NULL DEFAULT 0 CHECK (review_count >= 0),
        image_url TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_products_seller_status ON products(seller_id, status);
      CREATE INDEX IF NOT EXISTS idx_products_category_status ON products(category_id, status);

      CREATE TABLE IF NOT EXISTS product_variants (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        sku TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        attributes_json TEXT NOT NULL DEFAULT '{}',
        price_cents INTEGER NOT NULL CHECK (price_cents > 0),
        compare_at_cents INTEGER CHECK (compare_at_cents IS NULL OR compare_at_cents >= price_cents),
        currency TEXT NOT NULL DEFAULT 'USD',
        weight_grams INTEGER NOT NULL DEFAULT 250 CHECK (weight_grams > 0),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);

      CREATE TABLE IF NOT EXISTS inventory_balances (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
        on_hand_qty INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_qty >= 0),
        reserved_qty INTEGER NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0 AND reserved_qty <= on_hand_qty),
        safety_stock INTEGER NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE(variant_id, warehouse_id)
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_variant ON inventory_balances(variant_id);

      CREATE TABLE IF NOT EXISTS stock_ledger (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        movement_type TEXT NOT NULL CHECK (movement_type IN ('restock','adjustment','reserve','release','commit','return_restock','damage')),
        delta_on_hand INTEGER NOT NULL DEFAULT 0,
        delta_reserved INTEGER NOT NULL DEFAULT 0,
        reference_type TEXT NOT NULL,
        reference_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        actor_id TEXT,
        reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stock_ledger_variant_time ON stock_ledger(variant_id, created_at);

      CREATE TABLE IF NOT EXISTS inventory_reservations (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        order_id TEXT,
        qty INTEGER NOT NULL CHECK (qty > 0),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','committed','released','expired')),
        idempotency_key TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reservations_status_expiry ON inventory_reservations(status, expires_at);

      -- 003: Carts, Promotions, Orders, Payments, Shipping, Returns, Settlements & Reviews
      CREATE TABLE IF NOT EXISTS carts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cart_items (
        id TEXT PRIMARY KEY,
        cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        qty INTEGER NOT NULL CHECK (qty > 0 AND qty <= 100),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(cart_id, variant_id)
      );

      CREATE TABLE IF NOT EXISTS promotions (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage','fixed')),
        discount_value INTEGER NOT NULL CHECK (discount_value > 0),
        min_subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_subtotal_cents >= 0),
        max_discount_cents INTEGER,
        usage_limit INTEGER,
        per_user_limit INTEGER NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
        used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
        seller_id TEXT REFERENCES sellers(id),
        starts_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        customer_id TEXT NOT NULL REFERENCES users(id),
        status TEXT NOT NULL CHECK (status IN (
          'pending_payment','paid','partially_fulfilled','fulfilled',
          'shipped','delivered','cancelled','refund_pending','partially_refunded','refunded'
        )),
        currency TEXT NOT NULL DEFAULT 'USD',
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
        shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
        tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        promotion_code TEXT,
        shipping_address_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

      CREATE TABLE IF NOT EXISTS promotion_redemptions (
        id TEXT PRIMARY KEY,
        promotion_id TEXT NOT NULL REFERENCES promotions(id),
        order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_promo_redemptions_user ON promotion_redemptions(promotion_id, user_id);

      CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        seller_id TEXT NOT NULL REFERENCES sellers(id),
        product_id TEXT NOT NULL REFERENCES products(id),
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        sku TEXT NOT NULL,
        title_snapshot TEXT NOT NULL,
        unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
        qty INTEGER NOT NULL CHECK (qty > 0),
        fulfilled_qty INTEGER NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0 AND fulfilled_qty <= qty),
        refunded_qty INTEGER NOT NULL DEFAULT 0 CHECK (refunded_qty >= 0 AND refunded_qty <= qty),
        line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
        fulfillment_status TEXT NOT NULL DEFAULT 'pending' CHECK (fulfillment_status IN ('pending','packed','shipped','delivered','cancelled'))
      );
      CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_order_items_seller ON order_items(seller_id);

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id),
        provider TEXT NOT NULL,
        provider_payment_id TEXT UNIQUE,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        currency TEXT NOT NULL DEFAULT 'USD',
        status TEXT NOT NULL CHECK (status IN ('initiated','authorized','captured','failed','refunded','partially_refunded')),
        idempotency_key TEXT NOT NULL UNIQUE,
        failure_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

      CREATE TABLE IF NOT EXISTS webhook_events (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        signature_valid INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored_duplicate','failed')),
        error_message TEXT,
        received_at TEXT NOT NULL,
        processed_at TEXT,
        UNIQUE(provider, provider_event_id)
      );

      CREATE TABLE IF NOT EXISTS shipments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id),
        seller_id TEXT NOT NULL REFERENCES sellers(id),
        provider TEXT NOT NULL,
        provider_shipment_id TEXT UNIQUE,
        tracking_number TEXT UNIQUE,
        carrier TEXT NOT NULL DEFAULT 'MarketExpress',
        status TEXT NOT NULL CHECK (status IN ('label_created','picked_up','in_transit','delivered','failed','returned')),
        last_callback_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS returns (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id),
        order_item_id TEXT NOT NULL REFERENCES order_items(id),
        customer_id TEXT NOT NULL REFERENCES users(id),
        seller_id TEXT NOT NULL REFERENCES sellers(id),
        qty INTEGER NOT NULL CHECK (qty > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','received','refunded')),
        resolution_note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refunds (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id),
        payment_id TEXT NOT NULL REFERENCES payments(id),
        return_id TEXT REFERENCES returns(id),
        provider_refund_id TEXT UNIQUE,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
        idempotency_key TEXT NOT NULL UNIQUE,
        reason TEXT NOT NULL,
        approved_by TEXT REFERENCES users(id),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS commissions (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id),
        order_item_id TEXT NOT NULL UNIQUE REFERENCES order_items(id),
        seller_id TEXT NOT NULL REFERENCES sellers(id),
        gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
        commission_rate_bps INTEGER NOT NULL CHECK (commission_rate_bps BETWEEN 0 AND 5000),
        commission_cents INTEGER NOT NULL CHECK (commission_cents >= 0),
        net_payout_cents INTEGER NOT NULL CHECK (net_payout_cents >= 0),
        status TEXT NOT NULL DEFAULT 'accrued' CHECK (status IN ('accrued','settled','reversed')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settlements (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL REFERENCES sellers(id),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        gross_cents INTEGER NOT NULL,
        commission_cents INTEGER NOT NULL,
        refund_deductions_cents INTEGER NOT NULL DEFAULT 0,
        net_payout_cents INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','paid')),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        paid_at TEXT
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        order_id TEXT REFERENCES orders(id),
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        title TEXT NOT NULL,
        comment TEXT NOT NULL,
        is_verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE(product_id, user_id)
      );

      -- 004: Audit Logs, Idempotency & Jobs
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        correlation_id TEXT NOT NULL,
        actor_id TEXT,
        actor_role TEXT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status_code INTEGER,
        response_json TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS job_queue (
        id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed','dead_letter')),
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        next_run_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS email_outbox (
        id TEXT PRIMARY KEY,
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        template TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'sent_sandbox',
        created_at TEXT NOT NULL
      );

      -- 005: AI Metadata, Retrieval Chunks & Agent Governance
      CREATE TABLE IF NOT EXISTS ai_documents (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        seller_id TEXT,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        title TEXT NOT NULL,
        access_scope TEXT NOT NULL CHECK (access_scope IN ('public','customer_self','seller_tenant','support','admin')),
        allowed_roles_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        retention_until TEXT,
        revoked_at TEXT,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(tenant_id, source_type, source_id)
      );

      CREATE TABLE IF NOT EXISTS ai_document_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES ai_documents(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        access_scope TEXT NOT NULL,
        allowed_roles_json TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        source_ref TEXT NOT NULL,
        embedding_version TEXT NOT NULL,
        embedding_json TEXT NOT NULL,
        retention_until TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(document_id, chunk_index, embedding_version)
      );

      CREATE TABLE IF NOT EXISTS ai_requests (
        id TEXT PRIMARY KEY,
        correlation_id TEXT NOT NULL,
        user_id TEXT,
        user_role TEXT,
        tenant_id TEXT NOT NULL,
        feature TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        status TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        error_code TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_feedback (
        id TEXT PRIMARY KEY,
        correlation_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        rating TEXT NOT NULL CHECK (rating IN ('helpful','needs_correction')),
        correction_note TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }
}
