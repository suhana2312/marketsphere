import fs from 'node:fs';
import path from 'node:path';
import type { MarketDatabase } from '../db/database';
import { newId, nowIso, verifyHmacWebhook } from '../utils/crypto';
import { Errors, type AuthUser } from '../utils/errors';
import { InventoryService } from './inventory';
import { assertValidOrderTransition } from './checkout';
import { sendSandboxEmail, writeAuditLog, enqueueJob } from './audit';
import type { MetricsRegistry } from '../utils/logger';

export class IntegrationsService {
  private readonly inventory: InventoryService;

  constructor(
    private readonly db: MarketDatabase,
    private readonly paymentWebhookSecret: string,
    private readonly shippingWebhookSecret: string,
    private readonly metrics: MetricsRegistry,
  ) {
    this.inventory = new InventoryService(db);
  }

  /**
   * Processes verified, deduplicated payment webhooks (Assessment 08, 12, 15).
   * Prevents duplicate orders, double commits, or double commission accruals.
   */
  public handlePaymentWebhook(params: {
    rawBody: string;
    signature: string | undefined;
    payload: {
      eventId: string;
      eventType: 'payment.captured' | 'payment.failed';
      orderId: string;
      providerPaymentId: string;
      amountCents: number;
      failureReason?: string;
    };
    correlationId: string;
  }): { status: 'processed' | 'ignored_duplicate'; orderStatus?: string } {
    const valid = verifyHmacWebhook(params.rawBody, params.signature, this.paymentWebhookSecret);
    if (!valid) {
      this.metrics.webhooksRejectedTotal += 1;
      throw Errors.unauthorized('Invalid payment webhook HMAC signature', 'INVALID_WEBHOOK_SIGNATURE');
    }

    return this.db.withTransaction(() => {
      const existing = this.db.get<{ id: string }>(
        `SELECT id FROM webhook_events WHERE provider = 'payment_sandbox' AND provider_event_id = ?`,
        [params.payload.eventId],
      );
      const ts = nowIso();
      if (existing) {
        this.metrics.webhooksDuplicateTotal += 1;
        return { status: 'ignored_duplicate' };
      }

      const eventRowId = newId();
      this.db.run(
        `INSERT INTO webhook_events (id, provider, provider_event_id, event_type, signature_valid, payload_json, status, received_at)
         VALUES (?, 'payment_sandbox', ?, ?, 1, ?, 'received', ?)`,
        [eventRowId, params.payload.eventId, params.payload.eventType, params.rawBody, ts],
      );

      const order = this.db.get<{ id: string; customer_id: string; order_number: string; status: string; total_cents: number }>(
        'SELECT id, customer_id, order_number, status, total_cents FROM orders WHERE id = ?',
        [params.payload.orderId],
      );
      if (!order) {
        this.db.run(
          `UPDATE webhook_events SET status = 'failed', error_message = 'Order not found', processed_at = ? WHERE id = ?`,
          [ts, eventRowId],
        );
        throw Errors.notFound('Referenced order not found');
      }

      const payment = this.db.get<{ id: string; amount_cents: number; status: string }>(
        'SELECT id, amount_cents, status FROM payments WHERE order_id = ? AND provider_payment_id = ?',
        [order.id, params.payload.providerPaymentId],
      );
      if (!payment) {
        this.db.run(
          `UPDATE webhook_events SET status = 'failed', error_message = 'Provider payment ID mismatch', processed_at = ? WHERE id = ?`,
          [ts, eventRowId],
        );
        throw Errors.badRequest('Payment ID mismatch', undefined, 'PAYMENT_MISMATCH');
      }

      // Guard against amount mismatch incident (Assessment 15)
      if (params.payload.amountCents !== order.total_cents) {
        this.db.run(
          `UPDATE webhook_events SET status = 'failed', error_message = 'Amount mismatch', processed_at = ? WHERE id = ?`,
          [ts, eventRowId],
        );
        throw Errors.conflict(
          `Payment amount (${params.payload.amountCents}) does not match order total (${order.total_cents})`,
          'PAYMENT_AMOUNT_MISMATCH',
        );
      }

      if (params.payload.eventType === 'payment.captured') {
        if (payment.status !== 'captured') {
          this.db.run(
            `UPDATE payments SET status = 'captured', updated_at = ? WHERE id = ?`,
            [ts, payment.id],
          );
        }
        if (order.status === 'pending_payment') {
          assertValidOrderTransition(order.status, 'paid');
          this.db.run(`UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ?`, [ts, order.id]);
          this.inventory.commitOrderReservations(order.id, null);
          this.accrueOrderCommissions(order.id);
        }

        const customer = this.db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', [order.customer_id]);
        if (customer) {
          sendSandboxEmail(
            this.db,
            customer.email,
            `Payment confirmed for ${order.order_number}`,
            'payment_captured',
            { orderNumber: order.order_number, amountCents: order.total_cents },
            `email-pay-captured-${order.id}`,
          );
        }
        enqueueJob(this.db, 'shipment.prepare_label', { orderId: order.id }, `job-label-${order.id}`);
      } else {
        this.db.run(
          `UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`,
          [params.payload.failureReason ?? 'Sandbox card declined', ts, payment.id],
        );
        if (order.status === 'pending_payment') {
          this.db.run(`UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`, [ts, order.id]);
          const resvs = this.db.all<{ id: string }>(
            `SELECT id FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
            [order.id],
          );
          for (const r of resvs) {
            this.inventory.releaseReservation(r.id, 'released', null, 'Payment failed');
          }
        }
      }

      this.db.run(
        `UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE id = ?`,
        [ts, eventRowId],
      );
      this.metrics.webhooksProcessedTotal += 1;

      writeAuditLog(this.db, {
        correlationId: params.correlationId,
        action: `webhook.${params.payload.eventType}`,
        entityType: 'order',
        entityId: order.id,
        metadata: { eventId: params.payload.eventId, providerPaymentId: params.payload.providerPaymentId },
      });

      const updatedOrder = this.db.get<{ status: string }>('SELECT status FROM orders WHERE id = ?', [order.id]);
      return { status: 'processed', orderStatus: updatedOrder?.status };
    });
  }

  public accrueOrderCommissions(orderId: string): void {
    const items = this.db.all<{
      id: string;
      seller_id: string;
      line_total_cents: number;
      commission_rate_bps: number;
    }>(
      `SELECT oi.id, oi.seller_id, oi.line_total_cents, s.commission_rate_bps
       FROM order_items oi
       JOIN sellers s ON s.id = oi.seller_id
       WHERE oi.order_id = ?`,
      [orderId],
    );
    const ts = nowIso();
    for (const item of items) {
      const commissionCents = Math.round((item.line_total_cents * item.commission_rate_bps) / 10000);
      const netPayoutCents = Math.max(0, item.line_total_cents - commissionCents);
      this.db.run(
        `INSERT OR IGNORE INTO commissions (id, order_id, order_item_id, seller_id, gross_cents, commission_rate_bps, commission_cents, net_payout_cents, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'accrued', ?)`,
        [
          newId(),
          orderId,
          item.id,
          item.seller_id,
          item.line_total_cents,
          item.commission_rate_bps,
          commissionCents,
          netPayoutCents,
          ts,
        ],
      );
    }
  }

  public handleShippingWebhook(params: {
    rawBody: string;
    signature: string | undefined;
    payload: {
      eventId: string;
      shipmentId: string;
      status: 'picked_up' | 'in_transit' | 'delivered' | 'failed';
      errorMessage?: string;
    };
    correlationId: string;
  }): { status: 'processed' | 'ignored_duplicate' } {
    if (!verifyHmacWebhook(params.rawBody, params.signature, this.shippingWebhookSecret)) {
      this.metrics.webhooksRejectedTotal += 1;
      throw Errors.unauthorized('Invalid shipping webhook HMAC signature', 'INVALID_WEBHOOK_SIGNATURE');
    }

    return this.db.withTransaction(() => {
      const existing = this.db.get<{ id: string }>(
        `SELECT id FROM webhook_events WHERE provider = 'shipping_sandbox' AND provider_event_id = ?`,
        [params.payload.eventId],
      );
      if (existing) {
        this.metrics.webhooksDuplicateTotal += 1;
        return { status: 'ignored_duplicate' };
      }

      const ts = nowIso();
      this.db.run(
        `INSERT INTO webhook_events (id, provider, provider_event_id, event_type, signature_valid, payload_json, status, received_at, processed_at)
         VALUES (?, 'shipping_sandbox', ?, ?, 1, ?, 'processed', ?, ?)`,
        [newId(), params.payload.eventId, `shipment.${params.payload.status}`, params.rawBody, ts, ts],
      );

      const shipment = this.db.get<{ id: string; order_id: string }>(
        'SELECT id, order_id FROM shipments WHERE id = ?',
        [params.payload.shipmentId],
      );
      if (!shipment) {
        throw Errors.notFound('Shipment not found');
      }

      this.db.run(
        `UPDATE shipments SET status = ?, last_callback_error = ?, updated_at = ? WHERE id = ?`,
        [params.payload.status, params.payload.errorMessage ?? null, ts, shipment.id],
      );

      if (params.payload.status === 'delivered') {
        const allShipments = this.db.all<{ status: string }>(
          'SELECT status FROM shipments WHERE order_id = ?',
          [shipment.order_id],
        );
        if (allShipments.every((s) => s.status === 'delivered')) {
          this.db.run(
            `UPDATE orders SET status = 'delivered', updated_at = ? WHERE id = ? AND status IN ('shipped','fulfilled','paid')`,
            [ts, shipment.order_id],
          );
        }
      } else if (params.payload.status === 'failed') {
        enqueueJob(
          this.db,
          'shipping.retry_notification',
          { shipmentId: shipment.id, error: params.payload.errorMessage ?? 'Carrier callback failed' },
          `job-ship-fail-${params.payload.eventId}`,
        );
      }

      this.metrics.webhooksProcessedTotal += 1;
      writeAuditLog(this.db, {
        correlationId: params.correlationId,
        action: `shipping.callback_${params.payload.status}`,
        entityType: 'shipment',
        entityId: shipment.id,
        metadata: { eventId: params.payload.eventId },
      });
      return { status: 'processed' };
    });
  }

  /**
   * Idempotent refund execution with over-refund prevention (Capstone + Assessment 12 & 15).
   */
  public issueRefund(params: {
    orderId: string;
    amountCents: number;
    reason: string;
    returnId?: string | null;
    idempotencyKey: string;
    actor: AuthUser;
    correlationId: string;
  }): { refundId: string; status: string; amountCents: number; deduplicated: boolean } {
    return this.db.withTransaction(() => {
      const existing = this.db.get<{ id: string; status: string; amount_cents: number }>(
        'SELECT id, status, amount_cents FROM refunds WHERE idempotency_key = ?',
        [params.idempotencyKey],
      );
      if (existing) {
        return {
          refundId: existing.id,
          status: existing.status,
          amountCents: existing.amount_cents,
          deduplicated: true,
        };
      }

      const order = this.db.get<{ id: string; total_cents: number; status: string }>(
        'SELECT id, total_cents, status FROM orders WHERE id = ?',
        [params.orderId],
      );
      if (!order) throw Errors.notFound('Order not found');

      const payment = this.db.get<{ id: string; status: string; amount_cents: number }>(
        `SELECT id, status, amount_cents FROM payments WHERE order_id = ? AND status IN ('captured','partially_refunded') LIMIT 1`,
        [order.id],
      );
      if (!payment) {
        throw Errors.conflict('No captured payment found to refund for this order', 'PAYMENT_NOT_REFUNDABLE');
      }

      const refundedRow = this.db.get<{ total_refunded: number }>(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total_refunded FROM refunds WHERE order_id = ? AND status = 'succeeded'`,
        [order.id],
      );
      const alreadyRefunded = Number(refundedRow?.total_refunded ?? 0);
      if (params.amountCents <= 0 || alreadyRefunded + params.amountCents > payment.amount_cents) {
        throw Errors.conflict(
          `Refund exceeds remaining refundable balance ($${((payment.amount_cents - alreadyRefunded) / 100).toFixed(2)})`,
          'REFUND_LIMIT_EXCEEDED',
        );
      }

      const refundId = newId();
      const ts = nowIso();
      this.db.run(
        `INSERT INTO refunds (id, order_id, payment_id, return_id, provider_refund_id, amount_cents, status, idempotency_key, reason, approved_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)`,
        [
          refundId,
          order.id,
          payment.id,
          params.returnId ?? null,
          `ref_sbx_${refundId.slice(0, 12)}`,
          params.amountCents,
          params.idempotencyKey,
          params.reason,
          params.actor.id,
          ts,
        ],
      );

      const newTotalRefunded = alreadyRefunded + params.amountCents;
      const isFull = newTotalRefunded >= payment.amount_cents;
      this.db.run(`UPDATE payments SET status = ?, updated_at = ? WHERE id = ?`, [
        isFull ? 'refunded' : 'partially_refunded',
        ts,
        payment.id,
      ]);
      this.db.run(`UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`, [
        isFull ? 'refunded' : 'partially_refunded',
        ts,
        order.id,
      ]);
      if (params.returnId) {
        this.db.run(`UPDATE returns SET status = 'refunded', updated_at = ? WHERE id = ?`, [
          ts,
          params.returnId,
        ]);
      }

      writeAuditLog(this.db, {
        correlationId: params.correlationId,
        actor: params.actor,
        action: 'refund.succeeded',
        entityType: 'refund',
        entityId: refundId,
        metadata: { orderId: order.id, amountCents: params.amountCents, isFull },
      });

      return { refundId, status: 'succeeded', amountCents: params.amountCents, deduplicated: false };
    });
  }
}

/**
 * Safe file upload storage helper (Assessment 04):
 * - Allowlist extensions & MIME types
 * - Validate magic bytes (PNG/JPEG/WebP)
 * - Enforce max byte size
 * - Random UUID filenames to eliminate path traversal
 */
export function saveSafeImageUpload(
  storageDir: string,
  buffer: Buffer,
  mimeType: string,
  maxBytes: number,
): { fileName: string; sizeBytes: number } {
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw Errors.badRequest(`Image size must be between 1 byte and ${maxBytes} bytes`, undefined, 'INVALID_FILE_SIZE');
  }
  const allowed: Record<string, { ext: string; magicOk: (b: Buffer) => boolean }> = {
    'image/png': {
      ext: '.png',
      magicOk: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    },
    'image/jpeg': {
      ext: '.jpg',
      magicOk: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    },
    'image/webp': {
      ext: '.webp',
      magicOk: (b) =>
        b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
    },
  };

  const rule = allowed[mimeType.toLowerCase()];
  if (!rule) {
    throw Errors.badRequest('Only PNG, JPEG, and WebP images are permitted', undefined, 'INVALID_FILE_TYPE');
  }
  if (!rule.magicOk(buffer)) {
    throw Errors.badRequest('File content does not match declared image MIME type', undefined, 'FILE_SIGNATURE_MISMATCH');
  }

  fs.mkdirSync(storageDir, { recursive: true });
  const fileName = `${newId()}${rule.ext}`;
  const fullPath = path.resolve(storageDir, fileName);
  if (!fullPath.startsWith(path.resolve(storageDir))) {
    throw Errors.badRequest('Invalid upload path', undefined, 'PATH_TRAVERSAL_BLOCKED');
  }
  fs.writeFileSync(fullPath, buffer);
  return { fileName, sizeBytes: buffer.length };
}
