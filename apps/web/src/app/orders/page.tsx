'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Package, CreditCard, RotateCcw, Truck, ChevronDown, ChevronUp } from 'lucide-react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useAuth } from '@/components/Providers';

interface OrderRow {
  id: string;
  orderNumber: string;
  status: string;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  promotionCode: string | null;
  createdAt: string;
}

interface OrderDetail extends OrderRow {
  items: Array<{
    id: string;
    sku: string;
    title: string;
    qty: number;
    fulfilledQty: number;
    unitPriceCents: number;
    lineTotalCents: number;
    fulfillmentStatus: string;
  }>;
  shipments: Array<{
    id: string;
    carrier: string;
    trackingNumber: string;
    status: string;
    lastError: string | null;
  }>;
  refunds: Array<{ id: string; amountCents: number; status: string; reason: string }>;
}

interface ReturnRow {
  id: string;
  orderNumber: string;
  sku: string;
  itemTitle: string;
  qty: number;
  reason: string;
  status: string;
  resolution_note?: string | null;
}

const BADGE: Record<string, string> = {
  pending_payment: 'bg-amber-100 text-amber-800',
  paid: 'bg-blue-100 text-blue-800',
  partially_fulfilled: 'bg-indigo-100 text-indigo-800',
  fulfilled: 'bg-emerald-100 text-emerald-800',
  shipped: 'bg-cyan-100 text-cyan-800',
  delivered: 'bg-emerald-200 text-emerald-900',
  cancelled: 'bg-slate-200 text-slate-700',
  refunded: 'bg-rose-100 text-rose-800',
  partially_refunded: 'bg-rose-50 text-rose-700',
};

export default function OrdersPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [returnReason, setReturnReason] = useState('');

  const query = useQuery({
    queryKey: ['orders', user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<OrderRow[]>('/orders'),
  });

  const detailQuery = useQuery({
    queryKey: ['order-detail', expandedId],
    enabled: Boolean(user && expandedId),
    queryFn: () => apiFetch<OrderDetail>(`/orders/${expandedId}`),
  });

  const returnsQuery = useQuery({
    queryKey: ['returns', user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<ReturnRow[]>('/returns'),
  });

  if (!user) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <Package className="mx-auto h-10 w-10 text-slate-400" />
        <h1 className="mt-3 text-xl font-bold">Sign in to track orders</h1>
        <Link href="/login" className="mt-4 inline-block rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-bold text-white">
          Sign in
        </Link>
      </div>
    );
  }

  async function payOrder(orderId: string, outcome: 'captured' | 'failed') {
    await apiFetch(`/orders/${orderId}/pay-sandbox`, {
      method: 'POST',
      body: JSON.stringify({ outcome }),
    });
    setNotice(outcome === 'captured' ? 'Sandbox payment captured via HMAC webhook!' : 'Payment declined — reserved stock released.');
    qc.invalidateQueries({ queryKey: ['orders'] });
    qc.invalidateQueries({ queryKey: ['order-detail', orderId] });
  }

  async function requestReturn(orderId: string, orderItemId: string, maxQty: number) {
    const reason = returnReason.trim() || 'Item arrived defective or not as described';
    await apiFetch(`/orders/${orderId}/returns`, {
      method: 'POST',
      body: JSON.stringify({ orderItemId, qty: Math.min(1, maxQty), reason }),
    });
    setReturnReason('');
    setNotice('Return request submitted for seller/support review.');
    qc.invalidateQueries({ queryKey: ['returns'] });
  }

  const orders = query.data?.data ?? [];
  const returns = returnsQuery.data?.data ?? [];
  const detail = detailQuery.data?.data;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Orders, Tracking &amp; Returns</h1>
        <p className="text-sm text-slate-500">
          Live server-enforced order states, privacy-scoped to your role ({user.role}). Click any order to inspect tracking, pay in sandbox, or request a return.
        </p>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">
          {notice}
        </div>
      )}

      {orders.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No orders yet.{' '}
          <Link href="/" className="font-semibold text-brand-600 underline">Start shopping</Link>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((o) => {
            const open = expandedId === o.id;
            return (
              <div key={o.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-4 p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-mono text-sm font-bold text-slate-900">{o.orderNumber}</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE[o.status] || 'bg-slate-100'}`}>
                      {o.status}
                    </span>
                    <span className="text-xs text-slate-500">{new Date(o.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-extrabold text-slate-900">{formatMoney(o.totalCents)}</span>
                    {o.status === 'pending_payment' && (
                      <>
                        <button
                          type="button"
                          onClick={() => payOrder(o.id, 'captured')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <CreditCard className="h-3.5 w-3.5" /> Pay Sandbox
                        </button>
                        <button
                          type="button"
                          onClick={() => payOrder(o.id, 'failed')}
                          className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700"
                        >
                          Fail
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setExpandedId(open ? null : o.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Details {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {open && detail && detail.id === o.id && (
                  <div className="space-y-4 border-t border-slate-100 bg-slate-50 p-4 text-sm">
                    <div className="space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Order Items</p>
                      {detail.items.map((item) => (
                        <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3">
                          <div>
                            <p className="font-semibold text-slate-900">{item.title}</p>
                            <p className="font-mono text-xs text-slate-500">
                              {item.sku} · Qty {item.qty} · Fulfilled {item.fulfilledQty}/{item.qty} ({item.fulfillmentStatus})
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold">{formatMoney(item.lineTotalCents)}</span>
                            {['paid', 'fulfilled', 'shipped', 'delivered'].includes(detail.status) && (
                              <div className="flex items-center gap-1.5">
                                <input
                                  placeholder="Return reason"
                                  value={returnReason}
                                  onChange={(e) => setReturnReason(e.target.value)}
                                  className="w-36 rounded-lg border border-slate-300 px-2 py-1 text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={() => requestReturn(detail.id, item.id, item.qty)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-brand-600"
                                >
                                  <RotateCcw className="h-3 w-3" /> Return
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {detail.shipments.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                          <Truck className="h-3.5 w-3.5" /> Shipments &amp; Tracking
                        </p>
                        {detail.shipments.map((s) => (
                          <div key={s.id} className="flex flex-wrap items-center justify-between rounded-xl bg-white p-3 text-xs">
                            <span className="font-mono font-semibold">{s.carrier} · {s.trackingNumber}</span>
                            <span className="rounded-full bg-cyan-100 px-2.5 py-0.5 font-bold uppercase text-cyan-800">{s.status}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {detail.refunds.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Refunds</p>
                        {detail.refunds.map((r) => (
                          <div key={r.id} className="flex justify-between rounded-xl bg-white p-3 text-xs">
                            <span>{r.reason}</span>
                            <span className="font-bold text-rose-700">{formatMoney(r.amountCents)} ({r.status})</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Returns History */}
      {returns.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-bold text-slate-900">Return Requests</h2>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {returns.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{r.orderNumber}</td>
                    <td className="px-4 py-3 text-xs">{r.itemTitle}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{r.reason}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
