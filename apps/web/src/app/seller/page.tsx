'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Store } from 'lucide-react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useAuth } from '@/components/Providers';

interface InventoryRow {
  variantId: string;
  warehouseId: string;
  warehouseCode: string;
  sku: string;
  productTitle: string;
  variantTitle: string;
  priceCents: number;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  safetyStock: number;
}

interface SellerOrderRow {
  orderItemId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  sku: string;
  title: string;
  qty: number;
  fulfilledQty: number;
  lineTotalCents: number;
  fulfillmentStatus: string;
}

export default function SellerPortalPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);

  const allowed = user && ['seller', 'warehouse_operator', 'admin'].includes(user.role);

  const invQuery = useQuery({
    queryKey: ['seller-inv', user?.id],
    enabled: Boolean(allowed),
    queryFn: () => apiFetch<InventoryRow[]>('/seller/inventory'),
  });

  const ordersQuery = useQuery({
    queryKey: ['seller-orders', user?.id],
    enabled: Boolean(user && ['seller', 'admin'].includes(user.role)),
    queryFn: () => apiFetch<SellerOrderRow[]>('/seller/orders'),
  });

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <Store className="mx-auto h-10 w-10 text-slate-400" />
        <h1 className="mt-3 text-xl font-bold">Seller / Operations Access Required</h1>
        <p className="mt-2 text-sm text-slate-500">
          Sign in with the demo Seller, Warehouse Operator, or Admin account to manage catalog &amp; stock.
        </p>
        <Link href="/login" className="mt-4 inline-block rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-bold text-white">
          Sign in
        </Link>
      </div>
    );
  }

  async function restock(row: InventoryRow, delta: number) {
    await apiFetch('/inventory/adjust', {
      method: 'POST',
      headers: { 'Idempotency-Key': `ui-restock-${row.variantId}-${Date.now()}` },
      body: JSON.stringify({
        variantId: row.variantId,
        warehouseId: row.warehouseId,
        deltaOnHand: delta,
        movementType: 'restock',
        reason: 'Manual seller dashboard replenishment',
      }),
    });
    setNotice(`Restocked +${delta} units of ${row.sku}`);
    qc.invalidateQueries({ queryKey: ['seller-inv'] });
    qc.invalidateQueries({ queryKey: ['products'] });
  }

  const inventory = invQuery.data?.data ?? [];
  const orders = ordersQuery.data?.data ?? [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Seller &amp; Inventory Portal</h1>
          <p className="text-sm text-slate-500">
            Strictly isolated to your seller tenant. Idempotent stock ledger movements enforced server-side.
          </p>
        </div>
        <button
          type="button"
          onClick={() => qc.invalidateQueries()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">
          {notice}
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-bold text-slate-900">SKU Inventory Balances</h2>
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">SKU</th>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Warehouse</th>
                <th className="px-4 py-3">Price</th>
                <th className="px-4 py-3">On Hand</th>
                <th className="px-4 py-3">Reserved</th>
                <th className="px-4 py-3">Available</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inventory.map((row) => (
                <tr key={`${row.variantId}-${row.warehouseId}`} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono text-xs font-bold">{row.sku}</td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{row.productTitle}</div>
                    <div className="text-xs text-slate-500">{row.variantTitle}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{row.warehouseCode}</td>
                  <td className="px-4 py-3 font-semibold">{formatMoney(row.priceCents)}</td>
                  <td className="px-4 py-3">{row.onHandQty}</td>
                  <td className="px-4 py-3 text-amber-700">{row.reservedQty}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                        row.availableQty <= row.safetyStock
                          ? 'bg-red-100 text-red-700'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      {row.availableQty}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => restock(row, 5)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600"
                    >
                      <Plus className="h-3.5 w-3.5" /> Restock +5
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold text-slate-900">Seller Order Line Items</h2>
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          {orders.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No orders placed for your SKUs yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">SKU</th>
                  <th className="px-4 py-3">Qty</th>
                  <th className="px-4 py-3">Fulfilled</th>
                  <th className="px-4 py-3">Line Total</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.orderItemId}>
                    <td className="px-4 py-3 font-mono font-semibold">{o.orderNumber}</td>
                    <td className="px-4 py-3 font-mono text-xs">{o.sku}</td>
                    <td className="px-4 py-3">{o.qty}</td>
                    <td className="px-4 py-3">{o.fulfilledQty}</td>
                    <td className="px-4 py-3 font-semibold">{formatMoney(o.lineTotalCents)}</td>
                    <td className="px-4 py-3 text-xs font-semibold uppercase">{o.orderStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
