'use client';

import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Check, X } from 'lucide-react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useAuth } from '@/components/Providers';

interface Overview {
  users: number;
  sellers: number;
  pendingSellers: number;
  products: number;
  orders: number;
  gmvCents: number;
  commissionCents: number;
  lowStockSkus: number;
  webhooksProcessed: number;
  webhooksDuplicate: number;
  oversellPrevented: number;
}

interface SellerRow {
  id: string;
  businessName: string;
  supportEmail: string;
  commissionRateBps: number;
  status: string;
}

interface AiRequestRow {
  id: string;
  correlationId: string;
  userRole: string;
  provider: string;
  promptVersion: string;
  status: string;
  latencyMs: number;
  errorCode: string | null;
}

export default function AdminDashboardPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const isAdmin = user?.role === 'admin' || user?.role === 'support_agent';

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', user?.id],
    enabled: isAdmin,
    queryFn: () => apiFetch<Overview>('/admin/overview'),
  });

  const sellersQuery = useQuery({
    queryKey: ['admin-sellers', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<SellerRow[]>('/admin/sellers'),
  });

  const aiQuery = useQuery({
    queryKey: ['admin-ai-requests', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<AiRequestRow[]>('/ai/requests'),
  });

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center">
        <ShieldCheck className="mx-auto h-10 w-10 text-slate-400" />
        <h1 className="mt-3 text-xl font-bold">Admin / Support Access Required</h1>
        <Link href="/login" className="mt-4 inline-block rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-bold text-white">
          Sign in as Admin
        </Link>
      </div>
    );
  }

  async function decideSeller(id: string, status: 'approved' | 'rejected') {
    await apiFetch(`/admin/sellers/${id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ status, note: `Reviewed via Admin Dashboard` }),
    });
    qc.invalidateQueries({ queryKey: ['admin-sellers'] });
    qc.invalidateQueries({ queryKey: ['admin-overview'] });
  }

  const ov = overviewQuery.data?.data;
  const sellers = sellersQuery.data?.data ?? [];
  const aiLogs = aiQuery.data?.data ?? [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">Marketplace Admin Dashboard</h1>
        <p className="text-sm text-slate-500">
          Platform KPIs, seller onboarding governance, webhook deduplication &amp; AI observability.
        </p>
      </div>

      {ov && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            { label: 'Active GMV', value: formatMoney(ov.gmvCents) },
            { label: 'Accrued Commissions', value: formatMoney(ov.commissionCents) },
            { label: 'Total Orders', value: ov.orders },
            { label: 'Oversells Blocked', value: ov.oversellPrevented },
            { label: 'Pending Sellers', value: ov.pendingSellers },
            { label: 'Low-Stock SKUs', value: ov.lowStockSkus },
            { label: 'Webhooks Processed', value: ov.webhooksProcessed },
            { label: 'Duplicates Deduped', value: ov.webhooksDuplicate },
          ].map((kpi) => (
            <div key={kpi.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">{kpi.label}</p>
              <p className="mt-1 text-2xl font-extrabold text-slate-900">{kpi.value}</p>
            </div>
          ))}
        </div>
      )}

      {user?.role === 'admin' && (
        <>
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900">Seller Onboarding Queue</h2>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Business</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Commission</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sellers.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3 font-semibold text-slate-900">{s.businessName}</td>
                      <td className="px-4 py-3 text-slate-600">{s.supportEmail}</td>
                      <td className="px-4 py-3">{(s.commissionRateBps / 100).toFixed(1)}%</td>
                      <td className="px-4 py-3 text-xs font-bold uppercase">{s.status}</td>
                      <td className="px-4 py-3 text-right">
                        {s.status !== 'approved' && (
                          <div className="inline-flex gap-2">
                            <button
                              type="button"
                              onClick={() => decideSeller(s.id, 'approved')}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white"
                            >
                              <Check className="h-3.5 w-3.5" /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => decideSeller(s.id, 'rejected')}
                              className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white"
                            >
                              <X className="h-3.5 w-3.5" /> Reject
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900">
              AI Observability Logs (Metadata Only — No Secrets/PII)
            </h2>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
              {aiLogs.length === 0 ? (
                <p className="p-6 text-sm text-slate-500">
                  No AI requests recorded yet. Open the AI Assistant to generate traced metadata.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Correlation ID</th>
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Provider</th>
                      <th className="px-4 py-3">Prompt</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {aiLogs.map((l) => (
                      <tr key={l.id}>
                        <td className="px-4 py-2">{l.correlationId.slice(0, 12)}…</td>
                        <td className="px-4 py-2">{l.userRole}</td>
                        <td className="px-4 py-2">{l.provider}</td>
                        <td className="px-4 py-2">{l.promptVersion}</td>
                        <td className="px-4 py-2 font-bold">{l.status}</td>
                        <td className="px-4 py-2">{l.latencyMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
