'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  Trash2,
  CheckCircle2,
  Lock,
  AlertCircle,
  Minus,
  Plus,
  CreditCard,
  XCircle,
} from 'lucide-react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useAuth } from '@/components/Providers';

const addressSchema = z.object({
  fullName: z.string().min(2, 'Full name is required'),
  line1: z.string().min(3, 'Street address is required'),
  city: z.string().min(2, 'City is required'),
  state: z.string().min(2, 'State is required'),
  postalCode: z.string().min(3, 'Postal code is required'),
  country: z.string().min(2).default('US'),
});

interface CartData {
  items: Array<{
    variantId: string;
    qty: number;
    sku: string;
    variantTitle: string;
    productTitle: string;
    sellerName: string;
    priceCents: number;
    availableQty: number;
  }>;
  subtotalCents: number;
}

interface PricingPreview {
  engine: string;
  subtotal_cents: number;
  discount_cents: number;
  shipping_cents: number;
  tax_cents: number;
  total_cents: number;
  applied_promo: string | null;
  reason: string;
}

export default function CartPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromoQuery, setAppliedPromoQuery] = useState('');
  const [addr, setAddr] = useState({
    fullName: 'Alice Carter',
    line1: '742 Evergreen Terrace',
    city: 'Seattle',
    state: 'WA',
    postalCode: '98101',
    country: 'US',
  });
  const [submitting, setSubmitting] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orderResult, setOrderResult] = useState<{
    id: string;
    orderNumber: string;
    totalCents: number;
    discountCents: number;
    providerPaymentId: string;
    paymentStatus?: string;
    orderStatus?: string;
  } | null>(null);

  const cartQuery = useQuery({
    queryKey: ['cart', user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<CartData>('/cart'),
  });

  const cart = cartQuery.data?.data;
  const items = cart?.items ?? [];

  const previewQuery = useQuery({
    queryKey: ['pricing-preview', items.map((i) => `${i.variantId}:${i.qty}`).join(','), appliedPromoQuery],
    enabled: Boolean(user && items.length > 0),
    queryFn: () =>
      apiFetch<PricingPreview>('/pricing/preview', {
        method: 'POST',
        body: JSON.stringify({
          items: items.map((i) => ({ variantId: i.variantId, qty: i.qty })),
          promotionCode: appliedPromoQuery || undefined,
        }),
      }),
  });

  if (!user) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <h1 className="text-xl font-bold text-slate-900">Sign in to view your cart</h1>
        <p className="mt-2 text-sm text-slate-500">
          Cart items and checkout reservations are scoped securely to your authenticated session.
        </p>
        <Link href="/login" className="mt-5 inline-block rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-bold text-white">
          Sign in
        </Link>
      </div>
    );
  }

  async function updateQty(variantId: string, qty: number) {
    setError(null);
    if (qty < 1) return;
    try {
      await apiFetch(`/cart/items/${variantId}`, {
        method: 'PATCH',
        body: JSON.stringify({ qty }),
      });
      qc.invalidateQueries({ queryKey: ['cart'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function removeItem(variantId: string) {
    await apiFetch(`/cart/items/${variantId}`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['cart'] });
  }

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = addressSchema.safeParse(addr);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Please complete shipping address');
      return;
    }
    setSubmitting(true);
    try {
      const idemKey = `ui-chk-${user!.id}-${Date.now()}`;
      const res = await apiFetch<{
        id: string;
        orderNumber: string;
        totalCents: number;
        discountCents: number;
        providerPaymentId: string;
      }>('/checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          promotionCode: (appliedPromoQuery || promoCode).trim() || undefined,
          shippingAddress: parsed.data,
        }),
      });
      setOrderResult({ ...res.data, orderStatus: 'pending_payment', paymentStatus: 'initiated' });
      qc.invalidateQueries({ queryKey: ['cart'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['orders'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function paySandbox(outcome: 'captured' | 'failed') {
    if (!orderResult) return;
    setPaying(true);
    setError(null);
    try {
      const res = await apiFetch<{ status: string; orderStatus: string }>(
        `/orders/${orderResult.id}/pay-sandbox`,
        {
          method: 'POST',
          body: JSON.stringify({ outcome }),
        },
      );
      setOrderResult({
        ...orderResult,
        orderStatus: res.data.orderStatus || (outcome === 'captured' ? 'paid' : 'cancelled'),
        paymentStatus: outcome,
      });
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPaying(false);
    }
  }

  if (orderResult) {
    const isPaid = orderResult.orderStatus === 'paid';
    const isFailed = orderResult.paymentStatus === 'failed';
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        {isFailed ? (
          <XCircle className="mx-auto h-12 w-12 text-red-500" />
        ) : (
          <CheckCircle2 className={`mx-auto h-12 w-12 ${isPaid ? 'text-emerald-600' : 'text-amber-500'}`} />
        )}
        <h1 className="mt-4 text-2xl font-extrabold text-slate-900">
          {isPaid ? 'Payment Confirmed!' : isFailed ? 'Payment Failed (Stock Released)' : 'Order Reserved — Complete Sandbox Payment'}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Order <strong className="font-mono">{orderResult.orderNumber}</strong> · Intent{' '}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{orderResult.providerPaymentId}</code>
        </p>
        <div className="my-5 rounded-2xl bg-slate-50 p-4 text-sm">
          <div className="flex justify-between">
            <span>Status</span>
            <span className="font-bold uppercase">{orderResult.orderStatus}</span>
          </div>
          <div className="mt-1 flex justify-between">
            <span>Discount Applied</span>
            <span className="font-semibold text-emerald-700">-{formatMoney(orderResult.discountCents)}</span>
          </div>
          <div className="mt-2 flex justify-between text-base font-extrabold text-slate-900">
            <span>Total (Sandbox)</span>
            <span>{formatMoney(orderResult.totalCents)}</span>
          </div>
        </div>

        {error && <p className="mb-3 rounded-xl bg-red-50 p-3 text-xs text-red-700">{error}</p>}

        {orderResult.orderStatus === 'pending_payment' && (
          <div className="mb-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              disabled={paying}
              onClick={() => paySandbox('captured')}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <CreditCard className="h-4 w-4" /> Pay Now (HMAC Webhook Success)
            </button>
            <button
              type="button"
              disabled={paying}
              onClick={() => paySandbox('failed')}
              className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-5 py-2.5 text-sm font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
            >
              <XCircle className="h-4 w-4" /> Simulate Card Decline
            </button>
          </div>
        )}

        <div className="flex justify-center gap-3">
          <Link href="/orders" className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white">
            View Orders &amp; Tracking
          </Link>
          <Link href="/" className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700">
            Continue Shopping
          </Link>
        </div>
      </div>
    );
  }

  const preview = previewQuery.data?.data;

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <h1 className="text-2xl font-extrabold text-slate-900">Shopping Cart</h1>
        {items.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Your cart is empty.{' '}
            <Link href="/" className="font-semibold text-brand-600 underline">
              Browse products
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <div
                key={item.variantId}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900">{item.productTitle}</p>
                  <p className="text-xs text-slate-500">
                    {item.variantTitle} · <span className="font-mono">{item.sku}</span> · {item.sellerName}
                  </p>
                  <p className="mt-1 text-xs font-semibold text-slate-600">
                    {formatMoney(item.priceCents)} each · {item.availableQty} available
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      disabled={item.qty <= 1}
                      onClick={() => updateQty(item.variantId, item.qty - 1)}
                      className="p-2 text-slate-600 hover:bg-slate-200 disabled:opacity-40"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-8 text-center text-sm font-bold">{item.qty}</span>
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      disabled={item.qty >= item.availableQty}
                      onClick={() => updateQty(item.variantId, item.qty + 1)}
                      className="p-2 text-slate-600 hover:bg-slate-200 disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <span className="w-20 text-right text-sm font-extrabold text-slate-900">
                    {formatMoney(item.priceCents * item.qty)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeItem(item.variantId)}
                    aria-label={`Remove ${item.sku}`}
                    className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <form
        onSubmit={handleCheckout}
        className="space-y-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm h-fit"
      >
        <h2 className="text-lg font-bold text-slate-900">Order Summary</h2>

        {preview ? (
          <div className="space-y-1.5 rounded-2xl bg-slate-50 p-3.5 text-sm">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-semibold text-slate-900">{formatMoney(preview.subtotal_cents)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Discount</span>
              <span className="font-semibold text-emerald-700">-{formatMoney(preview.discount_cents)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Shipping</span>
              <span className="font-semibold text-slate-900">
                {preview.shipping_cents === 0 ? 'FREE' : formatMoney(preview.shipping_cents)}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Estimated Tax (8%)</span>
              <span className="font-semibold text-slate-900">{formatMoney(preview.tax_cents)}</span>
            </div>
            <div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
              <span>Total</span>
              <span>{formatMoney(preview.total_cents)}</span>
            </div>
            <p className="pt-1 text-[11px] text-slate-500">
              {preview.reason} · Pricing engine: <code className="font-mono">{preview.engine}</code>
            </p>
          </div>
        ) : (
          <div className="flex justify-between text-sm text-slate-600">
            <span>Subtotal</span>
            <span className="font-semibold text-slate-900">{formatMoney(cart?.subtotalCents ?? 0)}</span>
          </div>
        )}

        <div>
          <label className="text-xs font-semibold text-slate-600">Promotion Code</label>
          <div className="mt-1 flex gap-2">
            <input
              type="text"
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value)}
              placeholder="WELCOME10 or SAVE25"
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm uppercase"
            />
            <button
              type="button"
              onClick={() => setAppliedPromoQuery(promoCode.trim().toUpperCase())}
              className="rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-brand-600"
            >
              Apply
            </button>
          </div>
        </div>

        <div className="space-y-2 pt-2">
          <p className="text-xs font-semibold text-slate-600">Shipping Address</p>
          <input
            placeholder="Full name"
            value={addr.fullName}
            onChange={(e) => setAddr({ ...addr, fullName: e.target.value })}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            placeholder="Street address"
            value={addr.line1}
            onChange={(e) => setAddr({ ...addr, line1: e.target.value })}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              placeholder="City"
              value={addr.city}
              onChange={(e) => setAddr({ ...addr, city: e.target.value })}
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="State"
              value={addr.state}
              onChange={(e) => setAddr({ ...addr, state: e.target.value })}
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              placeholder="ZIP"
              value={addr.postalCode}
              onChange={(e) => setAddr({ ...addr, postalCode: e.target.value })}
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-xs text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </div>
        )}

        <button
          type="submit"
          disabled={items.length === 0 || submitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 py-3 text-sm font-bold text-white transition hover:bg-brand-700 disabled:bg-slate-300"
        >
          <Lock className="h-4 w-4" />
          {submitting ? 'Reserving stock…' : 'Place Order & Reserve Stock'}
        </button>
      </form>
    </div>
  );
}
