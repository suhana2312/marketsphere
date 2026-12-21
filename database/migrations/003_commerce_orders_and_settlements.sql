-- =============================================================================
-- Migration 003: Carts, Promotions, Orders, Payments, Shipping, Returns,
--                Reviews, Commissions & Seller Settlements
-- =============================================================================

CREATE TABLE IF NOT EXISTS carts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id     UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_id  UUID NOT NULL REFERENCES product_variants(id),
  qty         INTEGER NOT NULL CHECK (qty > 0 AND qty <= 100),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(cart_id, variant_id)
);

CREATE TABLE IF NOT EXISTS promotions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                TEXT NOT NULL UNIQUE,
  title               TEXT NOT NULL,
  discount_type       TEXT NOT NULL CHECK (discount_type IN ('percentage','fixed')),
  discount_value      INTEGER NOT NULL CHECK (discount_value > 0),
  min_subtotal_cents  INTEGER NOT NULL DEFAULT 0 CHECK (min_subtotal_cents >= 0),
  max_discount_cents  INTEGER CHECK (max_discount_cents IS NULL OR max_discount_cents > 0),
  usage_limit         INTEGER CHECK (usage_limit IS NULL OR usage_limit > 0),
  per_user_limit      INTEGER NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
  used_count          INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  seller_id           UUID REFERENCES sellers(id),
  starts_at           TIMESTAMPTZ NOT NULL,
  ends_at             TIMESTAMPTZ NOT NULL,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number        TEXT NOT NULL UNIQUE,
  customer_id         UUID NOT NULL REFERENCES users(id),
  status              TEXT NOT NULL CHECK (status IN (
                        'pending_payment','paid','partially_fulfilled','fulfilled',
                        'shipped','delivered','cancelled','refund_pending','partially_refunded','refunded'
                      )),
  currency            TEXT NOT NULL DEFAULT 'USD',
  subtotal_cents      INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents      INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  shipping_cents      INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
  tax_cents           INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents         INTEGER NOT NULL CHECK (total_cents >= 0),
  promotion_code      TEXT,
  shipping_address_json JSONB NOT NULL,
  idempotency_key     TEXT NOT NULL UNIQUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_customer_time ON orders(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS promotion_redemptions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  promotion_id UUID NOT NULL REFERENCES promotions(id),
  order_id    UUID NOT NULL UNIQUE REFERENCES orders(id),
  user_id     UUID NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_promo_redemptions_user ON promotion_redemptions(promotion_id, user_id);

CREATE TABLE IF NOT EXISTS order_items (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seller_id           UUID NOT NULL REFERENCES sellers(id),
  product_id          UUID NOT NULL REFERENCES products(id),
  variant_id          UUID NOT NULL REFERENCES product_variants(id),
  warehouse_id        UUID NOT NULL REFERENCES warehouses(id),
  sku                 TEXT NOT NULL,
  title_snapshot      TEXT NOT NULL,
  unit_price_cents    INTEGER NOT NULL CHECK (unit_price_cents > 0),
  qty                 INTEGER NOT NULL CHECK (qty > 0),
  fulfilled_qty       INTEGER NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0 AND fulfilled_qty <= qty),
  refunded_qty        INTEGER NOT NULL DEFAULT 0 CHECK (refunded_qty >= 0 AND refunded_qty <= qty),
  line_total_cents    INTEGER NOT NULL CHECK (line_total_cents >= 0),
  fulfillment_status  TEXT NOT NULL DEFAULT 'pending'
                        CHECK (fulfillment_status IN ('pending','packed','shipped','delivered','cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_seller ON order_items(seller_id);

CREATE TABLE IF NOT EXISTS payments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            UUID NOT NULL REFERENCES orders(id),
  provider            TEXT NOT NULL,
  provider_payment_id TEXT UNIQUE,
  amount_cents        INTEGER NOT NULL CHECK (amount_cents > 0),
  currency            TEXT NOT NULL DEFAULT 'USD',
  status              TEXT NOT NULL CHECK (status IN ('initiated','authorized','captured','failed','refunded','partially_refunded')),
  idempotency_key     TEXT NOT NULL UNIQUE,
  failure_reason      TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider          TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type        TEXT NOT NULL,
  signature_valid   BOOLEAN NOT NULL,
  payload_json      JSONB NOT NULL,
  status            TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored_duplicate','failed')),
  error_message     TEXT,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at      TIMESTAMPTZ,
  UNIQUE(provider, provider_event_id)
);

CREATE TABLE IF NOT EXISTS shipments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            UUID NOT NULL REFERENCES orders(id),
  seller_id           UUID NOT NULL REFERENCES sellers(id),
  provider            TEXT NOT NULL,
  provider_shipment_id TEXT UNIQUE,
  tracking_number     TEXT UNIQUE,
  carrier             TEXT NOT NULL DEFAULT 'MarketExpress',
  status              TEXT NOT NULL CHECK (status IN ('label_created','picked_up','in_transit','delivered','failed','returned')),
  last_callback_error TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS returns (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        UUID NOT NULL REFERENCES orders(id),
  order_item_id   UUID NOT NULL REFERENCES order_items(id),
  customer_id     UUID NOT NULL REFERENCES users(id),
  seller_id       UUID NOT NULL REFERENCES sellers(id),
  qty             INTEGER NOT NULL CHECK (qty > 0),
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('requested','approved','rejected','received','refunded')),
  resolution_note TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS refunds (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            UUID NOT NULL REFERENCES orders(id),
  payment_id          UUID NOT NULL REFERENCES payments(id),
  return_id           UUID REFERENCES returns(id),
  provider_refund_id  TEXT UNIQUE,
  amount_cents        INTEGER NOT NULL CHECK (amount_cents > 0),
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  idempotency_key     TEXT NOT NULL UNIQUE,
  reason              TEXT NOT NULL,
  approved_by         UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS commissions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            UUID NOT NULL REFERENCES orders(id),
  order_item_id       UUID NOT NULL UNIQUE REFERENCES order_items(id),
  seller_id           UUID NOT NULL REFERENCES sellers(id),
  gross_cents         INTEGER NOT NULL CHECK (gross_cents >= 0),
  commission_rate_bps INTEGER NOT NULL CHECK (commission_rate_bps BETWEEN 0 AND 5000),
  commission_cents    INTEGER NOT NULL CHECK (commission_cents >= 0),
  net_payout_cents    INTEGER NOT NULL CHECK (net_payout_cents >= 0),
  status              TEXT NOT NULL DEFAULT 'accrued' CHECK (status IN ('accrued','settled','reversed')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settlements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id       UUID NOT NULL REFERENCES sellers(id),
  period_start    TIMESTAMPTZ NOT NULL,
  period_end      TIMESTAMPTZ NOT NULL,
  gross_cents     INTEGER NOT NULL,
  commission_cents INTEGER NOT NULL,
  refund_deductions_cents INTEGER NOT NULL DEFAULT 0,
  net_payout_cents INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','paid')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at         TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS reviews (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id  UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id),
  order_id    UUID REFERENCES orders(id),
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title       TEXT NOT NULL,
  comment     TEXT NOT NULL,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(product_id, user_id)
);
