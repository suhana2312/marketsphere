'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Package } from 'lucide-react';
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
  const query = useQuery({
    queryKey: ['orders', user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<OrderRow[]>('/orders'),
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

  const orders = query.data?.data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Orders &amp; Tracking</h1>
        <p className="text-sm text-slate-500">
          Live server-enforced order states, privacy-scoped to your role ({user.role}).
        </p>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No orders yet.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Order #</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Promo</th>
                <th className="px-4 py-3">Discount</th>
                <th className="px-4 py-3">Total</th>
                <th className="px-4 py-3">Placed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">{o.orderNumber}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE[o.status] || 'bg-slate-100'}`}>
                      {o.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs font-mono text-slate-500">{o.promotionCode || '—'}</td>
                  <td className="px-4 py-3 text-emerald-700">{formatMoney(o.discountCents)}</td>
                  <td className="px-4 py-3 font-bold text-slate-900">{formatMoney(o.totalCents)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {new Date(o.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
