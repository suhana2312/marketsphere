import type { MarketDatabase } from '../db/database';
import { newId, nowIso } from '../utils/crypto';
import { Errors } from '../utils/errors';

export interface StockBalanceRow {
  id: string;
  variant_id: string;
  warehouse_id: string;
  on_hand_qty: number;
  reserved_qty: number;
  safety_stock: number;
  version: number;
}

export class InventoryService {
  constructor(private readonly db: MarketDatabase) {}

  public getBalanceForVariant(variantId: string): StockBalanceRow | undefined {
    return this.db.get<StockBalanceRow>(
      `SELECT * FROM inventory_balances
       WHERE variant_id = ?
       ORDER BY (on_hand_qty - reserved_qty) DESC
       LIMIT 1`,
      [variantId],
    );
  }

  public getAvailableQty(variantId: string): number {
    const row = this.db.get<{ avail: number }>(
      'SELECT COALESCE(SUM(on_hand_qty - reserved_qty), 0) AS avail FROM inventory_balances WHERE variant_id = ?',
      [variantId],
    );
    return Number(row?.avail ?? 0);
  }

  /**
   * Idempotent stock movement helper. If idempotencyKey already exists in stock_ledger,
   * returns the existing movement without double-applying the stock delta.
   */
  public adjustStock(params: {
    variantId: string;
    warehouseId: string;
    deltaOnHand: number;
    movementType: 'restock' | 'adjustment' | 'return_restock' | 'damage';
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    actorId?: string | null;
    reason?: string;
  }): { deduplicated: boolean; onHandQty: number; reservedQty: number; availableQty: number } {
    return this.db.withTransaction(() => {
      const existing = this.db.get<{ id: string }>(
        'SELECT id FROM stock_ledger WHERE idempotency_key = ?',
        [params.idempotencyKey],
      );
      const current = this.db.get<StockBalanceRow>(
        'SELECT * FROM inventory_balances WHERE variant_id = ? AND warehouse_id = ?',
        [params.variantId, params.warehouseId],
      );
      if (!current) {
        throw Errors.notFound('Inventory balance not found for variant/warehouse');
      }
      if (existing) {
        return {
          deduplicated: true,
          onHandQty: current.on_hand_qty,
          reservedQty: current.reserved_qty,
          availableQty: current.on_hand_qty - current.reserved_qty,
        };
      }

      const nextOnHand = current.on_hand_qty + params.deltaOnHand;
      if (nextOnHand < current.reserved_qty || nextOnHand < 0) {
        throw Errors.conflict(
          'Stock adjustment would drop on-hand below reserved quantity',
          'INVALID_STOCK_LEVEL',
        );
      }

      const ts = nowIso();
      this.db.run(
        `UPDATE inventory_balances
         SET on_hand_qty = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND version = ?`,
        [nextOnHand, ts, current.id, current.version],
      );
      this.db.run(
        `INSERT INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
          reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        [
          newId(),
          params.variantId,
          params.warehouseId,
          params.movementType,
          params.deltaOnHand,
          params.referenceType,
          params.referenceId,
          params.idempotencyKey,
          params.actorId ?? null,
          params.reason ?? null,
          ts,
        ],
      );

      return {
        deduplicated: false,
        onHandQty: nextOnHand,
        reservedQty: current.reserved_qty,
        availableQty: nextOnHand - current.reserved_qty,
      };
    });
  }

  /**
   * Atomically reserves stock inside the caller's active transaction (or starts one).
   * Prevents overselling via conditional UPDATE: (on_hand_qty - reserved_qty) >= qty.
   */
  public reserveStock(params: {
    variantId: string;
    userId: string;
    orderId?: string | null;
    qty: number;
    ttlSeconds: number;
    idempotencyKey: string;
  }): { reservationId: string; warehouseId: string; expiresAt: string; deduplicated: boolean } {
    if (params.qty <= 0 || !Number.isInteger(params.qty)) {
      throw Errors.badRequest('Reservation quantity must be a positive integer');
    }

    return this.db.withTransaction(() => {
      const existing = this.db.get<{
        id: string;
        warehouse_id: string;
        expires_at: string;
      }>('SELECT id, warehouse_id, expires_at FROM inventory_reservations WHERE idempotency_key = ?', [
        params.idempotencyKey,
      ]);
      if (existing) {
        return {
          reservationId: existing.id,
          warehouseId: existing.warehouse_id,
          expiresAt: existing.expires_at,
          deduplicated: true,
        };
      }

      const bal = this.db.get<StockBalanceRow>(
        `SELECT * FROM inventory_balances
         WHERE variant_id = ? AND (on_hand_qty - reserved_qty) >= ?
         ORDER BY (on_hand_qty - reserved_qty) DESC
         LIMIT 1`,
        [params.variantId, params.qty],
      );
      if (!bal) {
        throw Errors.conflict(
          'Insufficient stock available to reserve this item',
          'INSUFFICIENT_STOCK',
          { variantId: params.variantId, requestedQty: params.qty, availableQty: this.getAvailableQty(params.variantId) },
        );
      }

      const ts = nowIso();
      const updated = this.db.run(
        `UPDATE inventory_balances
         SET reserved_qty = reserved_qty + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND (on_hand_qty - reserved_qty) >= ?`,
        [params.qty, ts, bal.id, params.qty],
      );
      if (updated.changes !== 1) {
        throw Errors.conflict(
          'Concurrent checkout claimed the remaining stock',
          'INSUFFICIENT_STOCK',
        );
      }

      const reservationId = newId();
      const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000).toISOString();
      this.db.run(
        `INSERT INTO inventory_reservations (id, variant_id, warehouse_id, user_id, order_id, qty, status, idempotency_key, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
        [
          reservationId,
          params.variantId,
          bal.warehouse_id,
          params.userId,
          params.orderId ?? null,
          params.qty,
          params.idempotencyKey,
          expiresAt,
          ts,
          ts,
        ],
      );
      this.db.run(
        `INSERT INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
          reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
         VALUES (?, ?, ?, 'reserve', 0, ?, 'reservation', ?, ?, ?, 'Checkout stock reservation', ?)`,
        [
          newId(),
          params.variantId,
          bal.warehouse_id,
          params.qty,
          reservationId,
          `ledger-reserve-${params.idempotencyKey}`,
          params.userId,
          ts,
        ],
      );

      return { reservationId, warehouseId: bal.warehouse_id, expiresAt, deduplicated: false };
    });
  }

  public commitOrderReservations(orderId: string, actorId?: string | null): number {
    return this.db.withTransaction(() => {
      const reservations = this.db.all<{
        id: string;
        variant_id: string;
        warehouse_id: string;
        qty: number;
        status: string;
      }>('SELECT id, variant_id, warehouse_id, qty, status FROM inventory_reservations WHERE order_id = ?', [
        orderId,
      ]);
      let committed = 0;
      const ts = nowIso();
      for (const r of reservations) {
        if (r.status !== 'active') continue;
        this.db.run(
          `UPDATE inventory_balances
           SET on_hand_qty = on_hand_qty - ?, reserved_qty = reserved_qty - ?, version = version + 1, updated_at = ?
           WHERE variant_id = ? AND warehouse_id = ? AND reserved_qty >= ? AND on_hand_qty >= ?`,
          [r.qty, r.qty, ts, r.variant_id, r.warehouse_id, r.qty, r.qty],
        );
        this.db.run(
          `UPDATE inventory_reservations SET status = 'committed', updated_at = ? WHERE id = ?`,
          [ts, r.id],
        );
        this.db.run(
          `INSERT OR IGNORE INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
            reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
           VALUES (?, ?, ?, 'commit', ?, ?, 'order', ?, ?, ?, 'Payment captured - stock committed', ?)`,
          [
            newId(),
            r.variant_id,
            r.warehouse_id,
            -r.qty,
            -r.qty,
            orderId,
            `ledger-commit-${r.id}`,
            actorId ?? null,
            ts,
          ],
        );
        committed += 1;
      }
      return committed;
    });
  }

  public releaseReservation(
    reservationId: string,
    targetStatus: 'released' | 'expired' = 'released',
    actorId?: string | null,
    reason = 'Reservation released',
  ): boolean {
    return this.db.withTransaction(() => {
      const r = this.db.get<{
        id: string;
        variant_id: string;
        warehouse_id: string;
        order_id: string | null;
        qty: number;
        status: string;
      }>('SELECT * FROM inventory_reservations WHERE id = ?', [reservationId]);
      if (!r || r.status !== 'active') return false;

      const ts = nowIso();
      this.db.run(
        `UPDATE inventory_balances
         SET reserved_qty = MAX(0, reserved_qty - ?), version = version + 1, updated_at = ?
         WHERE variant_id = ? AND warehouse_id = ?`,
        [r.qty, ts, r.variant_id, r.warehouse_id],
      );
      this.db.run(
        `UPDATE inventory_reservations SET status = ?, updated_at = ? WHERE id = ?`,
        [targetStatus, ts, r.id],
      );
      this.db.run(
        `INSERT OR IGNORE INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved,
          reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
         VALUES (?, ?, ?, 'release', 0, ?, 'reservation', ?, ?, ?, ?, ?)`,
        [
          newId(),
          r.variant_id,
          r.warehouse_id,
          -r.qty,
          r.id,
          `ledger-release-${r.id}`,
          actorId ?? null,
          reason,
          ts,
        ],
      );
      if (r.order_id && targetStatus === 'expired') {
        this.db.run(
          `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending_payment'`,
          [ts, r.order_id],
        );
      }
      return true;
    });
  }

  public sweepExpiredReservations(referenceNowIso = nowIso()): number {
    const expired = this.db.all<{ id: string }>(
      `SELECT id FROM inventory_reservations WHERE status = 'active' AND expires_at <= ?`,
      [referenceNowIso],
    );
    let count = 0;
    for (const row of expired) {
      if (this.releaseReservation(row.id, 'expired', null, 'TTL expired - abandoned cart/checkout released')) {
        count += 1;
      }
    }
    return count;
  }
}
