'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Trash2, CheckCircle2, Lock, AlertCircle } from 'lucide-react';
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

export default function CartPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [promoCode, setPromoCode] = useState('');
  const [addr, setAddr] = useState({
    fullName: 'Alice Carter',
    line1: '742 Evergreen Terrace',
    city: 'Seattle',
    state: 'WA',
    postalCode: '98101',
    country: 'US',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orderResult, setOrderResult] = useState<{
    id: string;
    orderNumber: string;
    totalCents: number;
    discountCents: number;
    providerPaymentId: string;
  } | null>(null);

  const cartQuery = useQuery({
    queryKey: ['cart', user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<CartData>('/cart'),
  });

  if (!user) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <h1 className="text-xl font-bold text-slate-900">Sign in to view your cart</h1>
        <p className="mt-2 text-sm text-slate-500">
          Cart items and checkout reservations are scoped securely to your authenticated session.
        </p>
        <Link
          href="/login"
          className="mt-5 inline-block rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-bold text-white"
        >
          Sign in
        </Link>
      </div>
    );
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
          promotionCode: promoCode.trim() || undefined,
          shippingAddress: parsed.data,
        }),
      });
      setOrderResult(res.data);
      qc.invalidateQueries({ queryKey: ['cart'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['orders'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (orderResult) {
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-emerald-200 bg-white p-8 text-center shadow-sm">
        <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600" />
        <h1 className="mt-4 text-2xl font-extrabold text-slate-900">Order Reserved!</h1>
        <p className="mt-2 text-sm text-slate-600">
          Order <strong className="font-mono">{orderResult.orderNumber}</strong> created with atomic
          inventory reservation and sandbox payment intent{' '}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">
            {orderResult.providerPaymentId}
          </code>
          .
        </p>
        <div className="my-5 rounded-2xl bg-slate-50 p-4 text-sm">
          <div className="flex justify-between">
            <span>Discount Applied</span>
            <span className="font-semibold text-emerald-700">
              -{formatMoney(orderResult.discountCents)}
            </span>
          </div>
          <div className="mt-2 flex justify-between text-base font-extrabold text-slate-900">
            <span>Total Due (Sandbox)</span>
            <span>{formatMoney(orderResult.totalCents)}</span>
          </div>
        </div>
        <div className="flex justify-center gap-3">
          <Link href="/orders" className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white">
            Track Order
          </Link>
          <Link href="/" className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700">
            Continue Shopping
          </Link>
        </div>
      </div>
    );
  }

  const cart = cartQuery.data?.data;
  const items = cart?.items ?? [];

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
                className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div>
                  <p className="text-sm font-bold text-slate-900">{item.productTitle}</p>
                  <p className="text-xs text-slate-500">
                    {item.variantTitle} · <span className="font-mono">{item.sku}</span> ·{' '}
                    {item.sellerName}
                  </p>
                  <p className="mt-1 text-xs font-semibold text-slate-700">
                    {formatMoney(item.priceCents)} × {item.qty}
                  </p>
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-sm font-extrabold text-slate-900">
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
        className="space-y-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h2 className="text-lg font-bold text-slate-900">Checkout (Atomic Reservation)</h2>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between text-slate-600">
            <span>Subtotal</span>
            <span className="font-semibold text-slate-900">
              {formatMoney(cart?.subtotalCents ?? 0)}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Final discount, shipping, and tax are calculated authoritatively on the server.
          </p>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-600">Promotion Code</label>
          <input
            type="text"
            value={promoCode}
            onChange={(e) => setPromoCode(e.target.value)}
            placeholder="WELCOME10 or SAVE25"
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm uppercase"
          />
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
          {submitting ? 'Reserving stock…' : 'Place Sandbox Order'}
        </button>
      </form>
    </div>
  );
}
