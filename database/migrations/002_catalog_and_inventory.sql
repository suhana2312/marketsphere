-- =============================================================================
-- Migration 002: Catalog, Product Variants/SKUs, Inventory & Stock Ledger
-- Concurrency Strategy (Assessment 03 & 07):
--   inventory_balances.on_hand_qty >= reserved_qty >= 0 enforced via CHECK.
--   Checkout uses SELECT ... FOR UPDATE (PostgreSQL) or BEGIN IMMEDIATE (SQLite)
--   with conditional UPDATE to prevent overselling under concurrent load.
--   stock_ledger is append-only and idempotent via UNIQUE(idempotency_key).
-- =============================================================================

CREATE TABLE IF NOT EXISTS categories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  parent_id   UUID REFERENCES categories(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id       UUID NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
  category_id     UUID NOT NULL REFERENCES categories(id),
  slug            TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  brand           TEXT NOT NULL DEFAULT 'Generic',
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
  rating_avg      NUMERIC(3,2) NOT NULL DEFAULT 0.00 CHECK (rating_avg BETWEEN 0 AND 5),
  review_count    INTEGER NOT NULL DEFAULT 0 CHECK (review_count >= 0),
  image_url       TEXT,
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_seller_status ON products(seller_id, status);
CREATE INDEX IF NOT EXISTS idx_products_category_status ON products(category_id, status);
CREATE INDEX IF NOT EXISTS idx_products_title_fts ON products USING gin (to_tsvector('english', title || ' ' || description));

CREATE TABLE IF NOT EXISTS product_variants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku             TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  price_cents     INTEGER NOT NULL CHECK (price_cents > 0),
  compare_at_cents INTEGER CHECK (compare_at_cents IS NULL OR compare_at_cents >= price_cents),
  currency        TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  weight_grams    INTEGER NOT NULL DEFAULT 250 CHECK (weight_grams > 0),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);

CREATE TABLE IF NOT EXISTS inventory_balances (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id      UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  warehouse_id    UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  on_hand_qty     INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_qty >= 0),
  reserved_qty    INTEGER NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0 AND reserved_qty <= on_hand_qty),
  safety_stock    INTEGER NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  version         INTEGER NOT NULL DEFAULT 1,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(variant_id, warehouse_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_variant ON inventory_balances(variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_warehouse ON inventory_balances(warehouse_id);

CREATE TABLE IF NOT EXISTS stock_ledger (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id      UUID NOT NULL REFERENCES product_variants(id),
  warehouse_id    UUID NOT NULL REFERENCES warehouses(id),
  movement_type   TEXT NOT NULL CHECK (movement_type IN (
                    'restock','adjustment','reserve','release','commit','return_restock','damage'
                  )),
  delta_on_hand   INTEGER NOT NULL DEFAULT 0,
  delta_reserved  INTEGER NOT NULL DEFAULT 0,
  reference_type  TEXT NOT NULL,
  reference_id    TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_id        UUID REFERENCES users(id),
  reason          TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_ledger_variant_time ON stock_ledger(variant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS inventory_reservations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id      UUID NOT NULL REFERENCES product_variants(id),
  warehouse_id    UUID NOT NULL REFERENCES warehouses(id),
  user_id         UUID NOT NULL REFERENCES users(id),
  order_id        UUID,
  qty             INTEGER NOT NULL CHECK (qty > 0),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','committed','released','expired')),
  idempotency_key TEXT NOT NULL UNIQUE,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reservations_status_expiry ON inventory_reservations(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_reservations_order ON inventory_reservations(order_id);
