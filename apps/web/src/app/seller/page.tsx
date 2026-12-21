'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Store, Truck, Upload, Check, X } from 'lucide-react';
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

interface SellerProduct {
  id: string;
  slug: string;
  title: string;
  categoryName: string;
  status: string;
  variantCount: number;
  minPriceCents: number;
  availableStock: number;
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

interface CommissionRow {
  id: string;
  orderId: string;
  grossCents: number;
  commissionRateBps: number;
  commissionCents: number;
  netPayoutCents: number;
  status: string;
}

interface ReturnRow {
  id: string;
  orderNumber: string;
  itemTitle: string;
  qty: number;
  reason: string;
  status: string;
}

const SAMPLE_FEED = JSON.stringify(
  [
    { sku: 'apx-new-01', title: 'Studio Cable Kit', category: 'Audio', seller_id: 'apex', raw_price: '$29.99', stock_qty: 20 },
    { sku: 'APX-NEW-01', title: 'Studio Cable Kit Pro', category: 'Audio', seller_id: 'apex', raw_price: '34.50', stock_qty: 25 },
    { sku: 'BAD-ROW', title: 'Invalid Item', category: 'Audio', seller_id: 'apex', raw_price: '-10', stock_qty: 1 },
  ],
  null,
  2,
);

export default function SellerPortalPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'inventory' | 'products' | 'orders' | 'returns' | 'feed' | 'commissions'>('inventory');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newProd, setNewProd] = useState({ title: '', description: '', brand: 'ApexGear', categoryId: '40000000-0000-4000-8000-000000000001', sku: '', priceDollars: '49.99', initialStock: '10' });
  const [feedText, setFeedText] = useState(SAMPLE_FEED);
  const [feedResult, setFeedResult] = useState<Record<string, unknown> | null>(null);

  const allowed = user && ['seller', 'warehouse_operator', 'admin'].includes(user.role);
  const canManageSeller = user && ['seller', 'admin'].includes(user.role);

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    enabled: Boolean(allowed),
    queryFn: () => apiFetch<Array<{ id: string; slug: string; name: string }>>('/categories'),
  });

  const invQuery = useQuery({
    queryKey: ['seller-inv', user?.id],
    enabled: Boolean(allowed),
    queryFn: () => apiFetch<InventoryRow[]>('/seller/inventory'),
  });

  const prodsQuery = useQuery({
    queryKey: ['seller-products', user?.id],
    enabled: Boolean(canManageSeller),
    queryFn: () => apiFetch<SellerProduct[]>('/seller/products'),
  });

  const ordersQuery = useQuery({
    queryKey: ['seller-orders', user?.id],
    enabled: Boolean(canManageSeller),
    queryFn: () => apiFetch<SellerOrderRow[]>('/seller/orders'),
  });

  const commQuery = useQuery({
    queryKey: ['seller-commissions', user?.id],
    enabled: Boolean(canManageSeller),
    queryFn: () => apiFetch<CommissionRow[]>('/seller/commissions'),
  });

  const returnsQuery = useQuery({
    queryKey: ['returns', user?.id],
    enabled: Boolean(canManageSeller),
    queryFn: () => apiFetch<ReturnRow[]>('/returns'),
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
    setError(null);
    try {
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
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createProduct(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/seller/products', {
        method: 'POST',
        body: JSON.stringify({
          categoryId: newProd.categoryId,
          title: newProd.title,
          description: newProd.description,
          brand: newProd.brand,
          status: 'active',
          initialSku: {
            sku: newProd.sku.toUpperCase(),
            title: 'Standard',
            priceCents: Math.round(Number(newProd.priceDollars) * 100),
            initialStock: Number(newProd.initialStock) || 0,
          },
        }),
      });
      setNewProd({ ...newProd, title: '', description: '', sku: '' });
      setNotice('Product created and published with initial SKU & stock ledger entry!');
      qc.invalidateQueries({ queryKey: ['seller-products'] });
      qc.invalidateQueries({ queryKey: ['seller-inv'] });
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function fulfillItem(o: SellerOrderRow) {
    setError(null);
    try {
      await apiFetch(`/orders/${o.orderId}/fulfill`, {
        method: 'POST',
        body: JSON.stringify({ orderItemId: o.orderItemId, qtyToFulfill: 1 }),
      });
      setNotice(`Fulfilled 1 unit of ${o.sku} on ${o.orderNumber}`);
      qc.invalidateQueries({ queryKey: ['seller-orders'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createShipment(orderId: string) {
    setError(null);
    try {
      const res = await apiFetch<{ trackingNumber: string }>(`/orders/${orderId}/shipments`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setNotice(`Shipment label created: ${res.data.trackingNumber}`);
      qc.invalidateQueries({ queryKey: ['seller-orders'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function decideReturn(id: string, status: 'approved' | 'rejected') {
    await apiFetch(`/returns/${id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ status, note: `Reviewed via Seller Portal` }),
    });
    setNotice(`Return marked ${status}`);
    qc.invalidateQueries({ queryKey: ['returns'] });
  }

  async function runFeedImport() {
    setError(null);
    try {
      const rows = JSON.parse(feedText);
      const res = await apiFetch<Record<string, unknown>>('/seller/feed/import', {
        method: 'POST',
        body: JSON.stringify({ rows }),
      });
      setFeedResult(res.data);
      setNotice('Bulk feed processed via FastAPI Python pricing engine!');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const tabs = [
    { id: 'inventory', label: 'Inventory' },
    ...(canManageSeller
      ? [
          { id: 'products', label: 'Products' },
          { id: 'orders', label: 'Orders & Shipping' },
          { id: 'returns', label: 'Returns' },
          { id: 'feed', label: 'Bulk Feed Engine' },
          { id: 'commissions', label: 'Commissions' },
        ]
      : []),
  ] as const;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Seller &amp; Inventory Portal</h1>
          <p className="text-sm text-slate-500">
            Strictly isolated to your seller tenant. Idempotent stock ledger, shipments &amp; FastAPI feed normalization.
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

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${
              tab === t.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {notice && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{notice}</div>}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">{error}</div>}

      {tab === 'inventory' && (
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
              {(invQuery.data?.data ?? []).map((row) => (
                <tr key={`${row.variantId}-${row.warehouseId}`}>
                  <td className="px-4 py-3 font-mono text-xs font-bold">{row.sku}</td>
                  <td className="px-4 py-3">
                    <div className="font-semibold">{row.productTitle}</div>
                    <div className="text-xs text-slate-500">{row.variantTitle}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{row.warehouseCode}</td>
                  <td className="px-4 py-3 font-semibold">{formatMoney(row.priceCents)}</td>
                  <td className="px-4 py-3">{row.onHandQty}</td>
                  <td className="px-4 py-3 text-amber-700">{row.reservedQty}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${row.availableQty <= row.safetyStock ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {row.availableQty}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => restock(row, 5)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600"
                    >
                      <Plus className="h-3.5 w-3.5" /> +5
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'products' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Price</th>
                  <th className="px-4 py-3">Stock</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(prodsQuery.data?.data ?? []).map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-semibold">{p.title}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{p.categoryName}</td>
                    <td className="px-4 py-3 font-semibold">{formatMoney(p.minPriceCents)}</td>
                    <td className="px-4 py-3">{p.availableStock}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={createProduct} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm h-fit">
            <h2 className="text-base font-bold">Add New Product &amp; SKU</h2>
            <input required minLength={3} placeholder="Product title" value={newProd.title} onChange={(e) => setNewProd({ ...newProd, title: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            <textarea required minLength={10} rows={2} placeholder="Description (min 10 chars)" value={newProd.description} onChange={(e) => setNewProd({ ...newProd, description: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            <select value={newProd.categoryId} onChange={(e) => setNewProd({ ...newProd, categoryId: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm">
              {(categoriesQuery.data?.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input required minLength={3} placeholder="SKU (e.g. APX-NEW-01)" value={newProd.sku} onChange={(e) => setNewProd({ ...newProd, sku: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono uppercase" />
            <div className="grid grid-cols-2 gap-2">
              <input required type="number" step="0.01" min="0.01" placeholder="Price USD" value={newProd.priceDollars} onChange={(e) => setNewProd({ ...newProd, priceDollars: e.target.value })} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <input required type="number" min="0" placeholder="Initial stock" value={newProd.initialStock} onChange={(e) => setNewProd({ ...newProd, initialStock: e.target.value })} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white hover:bg-brand-700">Create Product</button>
          </form>
        </div>
      )}

      {tab === 'orders' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          {(ordersQuery.data?.data ?? []).length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No orders placed for your SKUs yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">SKU</th>
                  <th className="px-4 py-3">Fulfilled</th>
                  <th className="px-4 py-3">Total</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(ordersQuery.data?.data ?? []).map((o) => (
                  <tr key={o.orderItemId}>
                    <td className="px-4 py-3 font-mono font-semibold">{o.orderNumber}</td>
                    <td className="px-4 py-3 font-mono text-xs">{o.sku}</td>
                    <td className="px-4 py-3">{o.fulfilledQty}/{o.qty}</td>
                    <td className="px-4 py-3 font-semibold">{formatMoney(o.lineTotalCents)}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{o.orderStatus}</td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {['paid', 'partially_fulfilled'].includes(o.orderStatus) && o.fulfilledQty < o.qty && (
                        <button type="button" onClick={() => fulfillItem(o)} className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white">Fulfill +1</button>
                      )}
                      {['paid', 'partially_fulfilled', 'fulfilled'].includes(o.orderStatus) && (
                        <button type="button" onClick={() => createShipment(o.orderId)} className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white">
                          <Truck className="h-3 w-3" /> Ship
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'returns' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          {(returnsQuery.data?.data ?? []).length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No return requests yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(returnsQuery.data?.data ?? []).map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{r.orderNumber}</td>
                    <td className="px-4 py-3 text-xs">{r.itemTitle}</td>
                    <td className="px-4 py-3 text-xs">{r.reason}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{r.status}</td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {r.status === 'requested' && (
                        <>
                          <button type="button" onClick={() => decideReturn(r.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white"><Check className="h-3 w-3" /> Approve</button>
                          <button type="button" onClick={() => decideReturn(r.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white"><X className="h-3 w-3" /> Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'feed' && (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold">Python Pricing &amp; Bulk Feed Engine</h2>
              <p className="text-xs text-slate-500">Validates, deduplicates SKUs, computes commissions, and isolates malformed rows via FastAPI.</p>
            </div>
            <button type="button" onClick={runFeedImport} className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700">
              <Upload className="h-4 w-4" /> Normalize Feed
            </button>
          </div>
          <textarea rows={8} value={feedText} onChange={(e) => setFeedText(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-xs" />
          {feedResult && (
            <pre className="max-h-72 overflow-auto rounded-xl bg-slate-900 p-4 text-xs text-emerald-300">
              {JSON.stringify(feedResult, null, 2)}
            </pre>
          )}
        </div>
      )}

      {tab === 'commissions' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          {(commQuery.data?.data ?? []).length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No accrued commissions yet (generated when orders are paid).</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Gross</th>
                  <th className="px-4 py-3">Rate</th>
                  <th className="px-4 py-3">Fee</th>
                  <th className="px-4 py-3">Net Payout</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(commQuery.data?.data ?? []).map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-semibold">{formatMoney(c.grossCents)}</td>
                    <td className="px-4 py-3">{(c.commissionRateBps / 100).toFixed(1)}%</td>
                    <td className="px-4 py-3 text-rose-700">-{formatMoney(c.commissionCents)}</td>
                    <td className="px-4 py-3 font-bold text-emerald-700">{formatMoney(c.netPayoutCents)}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{c.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
