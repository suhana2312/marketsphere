'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Check, X, Bot, Play, RefreshCw } from 'lucide-react';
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
  activeReservations: number;
  openReturns: number;
}

interface AgentRun {
  run_id: string;
  order_id: string;
  requested_refund_cents: number;
  current_node: string;
  requires_approval: boolean;
  checkpoints: Array<{ step: number; node: string; ts: string }>;
  outcome: Record<string, unknown> | null;
}

export default function AdminDashboardPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'promotions' | 'settlements' | 'agent' | 'logs'>('overview');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [promo, setPromo] = useState({ code: '', title: '', discountType: 'percentage', discountValue: '15', minDollars: '50' });
  const [agentInput, setAgentInput] = useState({ orderId: 'MS-2026-DEMO0001', amountDollars: '120', reason: 'Defective audio driver' });
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);

  const isAdmin = user?.role === 'admin' || user?.role === 'support_agent';

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', user?.id],
    enabled: isAdmin,
    queryFn: () => apiFetch<Overview>('/admin/overview'),
  });

  const sellersQuery = useQuery({
    queryKey: ['admin-sellers', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<Array<{ id: string; businessName: string; supportEmail: string; commissionRateBps: number; status: string }>>('/admin/sellers'),
  });

  const promosQuery = useQuery({
    queryKey: ['admin-promos', user?.id],
    enabled: isAdmin,
    queryFn: () => apiFetch<Array<{ id: string; code: string; title: string; discount_type: string; discount_value: number; used_count: number; is_active: number }>>('/admin/promotions'),
  });

  const settlementsQuery = useQuery({
    queryKey: ['admin-settlements', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<Array<{ id: string; seller_id: string; gross_cents: number; commission_cents: number; net_payout_cents: number; status: string }>>('/admin/settlements'),
  });

  const aiQuery = useQuery({
    queryKey: ['admin-ai-requests', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<Array<{ id: string; correlationId: string; userRole: string; provider: string; promptVersion: string; status: string; latencyMs: number }>>('/ai/requests'),
  });

  const auditQuery = useQuery({
    queryKey: ['admin-audit', user?.id],
    enabled: user?.role === 'admin',
    queryFn: () => apiFetch<Array<{ id: string; correlation_id: string; actor_role: string; action: string; entity_type: string; created_at: string }>>('/admin/audit-logs'),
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
    await apiFetch(`/admin/sellers/${id}/decision`, { method: 'POST', body: JSON.stringify({ status, note: 'Reviewed via Admin Dashboard' }) });
    setNotice(`Seller ${status}`);
    qc.invalidateQueries({ queryKey: ['admin-sellers'] });
    qc.invalidateQueries({ queryKey: ['admin-overview'] });
  }

  async function sweepReservations() {
    const res = await apiFetch<{ releasedCount: number }>('/inventory/sweep-expired', { method: 'POST' });
    setNotice(`Expired reservation sweep complete: ${res.data.releasedCount} released.`);
    qc.invalidateQueries({ queryKey: ['admin-overview'] });
  }

  async function createPromo(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/admin/promotions', {
        method: 'POST',
        body: JSON.stringify({
          code: promo.code.toUpperCase(),
          title: promo.title,
          discountType: promo.discountType,
          discountValue: promo.discountType === 'fixed' ? Math.round(Number(promo.discountValue) * 100) : Number(promo.discountValue),
          minSubtotalCents: Math.round(Number(promo.minDollars) * 100),
        }),
      });
      setPromo({ code: '', title: '', discountType: 'percentage', discountValue: '15', minDollars: '50' });
      setNotice('Promotion created!');
      qc.invalidateQueries({ queryKey: ['admin-promos'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function generateSettlement(sellerId: string) {
    const res = await apiFetch<{ generated?: boolean; message?: string; netPayoutCents?: number }>('/admin/settlements/generate', {
      method: 'POST',
      body: JSON.stringify({ sellerId }),
    });
    setNotice(res.data.message || `Settlement generated (${formatMoney(res.data.netPayoutCents ?? 0)})`);
    qc.invalidateQueries({ queryKey: ['admin-settlements'] });
  }

  async function paySettlement(id: string) {
    await apiFetch(`/admin/settlements/${id}/pay`, { method: 'POST' });
    setNotice('Settlement marked paid!');
    qc.invalidateQueries({ queryKey: ['admin-settlements'] });
  }

  async function startAgent() {
    setError(null);
    try {
      const res = await apiFetch<AgentRun>('/ai/agent/runs', {
        method: 'POST',
        body: JSON.stringify({
          orderId: agentInput.orderId,
          requestedRefundCents: Math.round(Number(agentInput.amountDollars) * 100),
          reason: agentInput.reason,
          idempotencyKey: `admin-ui-${Date.now()}`,
        }),
      });
      setActiveRun(res.data);
      setNotice(`Agent run reached node: ${res.data.current_node}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function decideAgent(approved: boolean) {
    if (!activeRun) return;
    setError(null);
    try {
      const res = await apiFetch<AgentRun>(`/ai/agent/runs/${activeRun.run_id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ approved, note: approved ? 'Approved via Admin HITL panel' : 'Rejected by reviewer' }),
      });
      setActiveRun(res.data);
      setNotice(`HITL decision applied — final node: ${res.data.current_node}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const ov = overviewQuery.data?.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Marketplace Admin &amp; AI Governance</h1>
          <p className="text-sm text-slate-500">
            Platform KPIs, seller onboarding, promotions, settlements, HITL refund agent &amp; audit logs.
          </p>
        </div>
        <button type="button" onClick={sweepReservations} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold hover:bg-slate-50">
          <RefreshCw className="h-3.5 w-3.5" /> Sweep Expired Reservations
        </button>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'overview', label: 'Overview & Sellers' },
          { id: 'promotions', label: 'Promotions' },
          { id: 'settlements', label: 'Settlements' },
          { id: 'agent', label: 'HITL Refund Agent' },
          { id: 'logs', label: 'AI & Audit Logs' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`rounded-xl px-4 py-2 text-sm font-semibold ${tab === t.id ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {notice && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{notice}</div>}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">{error}</div>}

      {tab === 'overview' && (
        <div className="space-y-6">
          {ov && (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {[
                { label: 'Active GMV', value: formatMoney(ov.gmvCents) },
                { label: 'Commissions', value: formatMoney(ov.commissionCents) },
                { label: 'Orders', value: ov.orders },
                { label: 'Oversells Blocked', value: ov.oversellPrevented },
                { label: 'Pending Sellers', value: ov.pendingSellers },
                { label: 'Active Reservations', value: ov.activeReservations },
                { label: 'Open Returns', value: ov.openReturns },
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
                  {(sellersQuery.data?.data ?? []).map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3 font-semibold">{s.businessName}</td>
                      <td className="px-4 py-3 text-slate-600">{s.supportEmail}</td>
                      <td className="px-4 py-3">{(s.commissionRateBps / 100).toFixed(1)}%</td>
                      <td className="px-4 py-3 text-xs font-bold uppercase">{s.status}</td>
                      <td className="px-4 py-3 text-right space-x-2">
                        {s.status === 'approved' && (
                          <button type="button" onClick={() => generateSettlement(s.id)} className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white">Settle Commissions</button>
                        )}
                        {s.status !== 'approved' && (
                          <>
                            <button type="button" onClick={() => decideSeller(s.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white"><Check className="h-3.5 w-3.5" /> Approve</button>
                            <button type="button" onClick={() => decideSeller(s.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white"><X className="h-3.5 w-3.5" /> Reject</button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'promotions' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3">Value</th>
                  <th className="px-4 py-3">Used</th>
                  <th className="px-4 py-3">Active</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(promosQuery.data?.data ?? []).map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-mono font-bold">{p.code}</td>
                    <td className="px-4 py-3">{p.title}</td>
                    <td className="px-4 py-3">{p.discount_type === 'percentage' ? `${p.discount_value}%` : formatMoney(p.discount_value)}</td>
                    <td className="px-4 py-3">{p.used_count}</td>
                    <td className="px-4 py-3 font-bold">{p.is_active ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {user?.role === 'admin' && (
            <form onSubmit={createPromo} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm h-fit">
              <h2 className="text-base font-bold">Create Promotion</h2>
              <input required placeholder="Code (e.g. SPRING15)" value={promo.code} onChange={(e) => setPromo({ ...promo, code: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono uppercase" />
              <input required placeholder="Description" value={promo.title} onChange={(e) => setPromo({ ...promo, title: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <select value={promo.discountType} onChange={(e) => setPromo({ ...promo, discountType: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm">
                <option value="percentage">Percentage (%)</option>
                <option value="fixed">Fixed USD ($)</option>
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" min="1" placeholder="Value" value={promo.discountValue} onChange={(e) => setPromo({ ...promo, discountValue: e.target.value })} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
                <input required type="number" min="0" placeholder="Min subtotal $" value={promo.minDollars} onChange={(e) => setPromo({ ...promo, minDollars: e.target.value })} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <button type="submit" className="w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">Create Coupon</button>
            </form>
          )}
        </div>
      )}

      {tab === 'settlements' && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          {(settlementsQuery.data?.data ?? []).length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No settlements generated yet. Click "Settle Commissions" on an approved seller in Overview.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Seller</th>
                  <th className="px-4 py-3">Gross</th>
                  <th className="px-4 py-3">Commission</th>
                  <th className="px-4 py-3">Net Payout</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(settlementsQuery.data?.data ?? []).map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-mono text-xs">{s.seller_id.slice(0, 12)}…</td>
                    <td className="px-4 py-3">{formatMoney(s.gross_cents)}</td>
                    <td className="px-4 py-3 text-rose-700">-{formatMoney(s.commission_cents)}</td>
                    <td className="px-4 py-3 font-bold text-emerald-700">{formatMoney(s.net_payout_cents)}</td>
                    <td className="px-4 py-3 text-xs font-bold uppercase">{s.status}</td>
                    <td className="px-4 py-3 text-right">
                      {s.status !== 'paid' && (
                        <button type="button" onClick={() => paySettlement(s.id)} className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white">Mark Paid</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'agent' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-brand-600" />
              <h2 className="text-base font-bold">Stateful Refund Agent (Human-in-the-Loop)</h2>
            </div>
            <p className="text-xs text-slate-500">
              Executes the FastAPI LangGraph-style workflow. Refunds ≥ $50 automatically pause at <code>awaiting_human_approval</code> until a support agent or admin approves.
            </p>
            <input placeholder="Order ID" value={agentInput.orderId} onChange={(e) => setAgentInput({ ...agentInput, orderId: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono" />
            <input type="number" placeholder="Refund amount ($)" value={agentInput.amountDollars} onChange={(e) => setAgentInput({ ...agentInput, amountDollars: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            <input placeholder="Reason" value={agentInput.reason} onChange={(e) => setAgentInput({ ...agentInput, reason: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            <button type="button" onClick={startAgent} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700">
              <Play className="h-4 w-4" /> Start Agent Workflow
            </button>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h3 className="text-base font-bold">Checkpointed State &amp; HITL Gate</h3>
            {!activeRun ? (
              <p className="text-sm text-slate-500">Run the workflow on the left to inspect checkpoints and human approval controls.</p>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-slate-500">Run {activeRun.run_id.slice(0, 8)}</span>
                  <span className="rounded-full bg-brand-100 px-3 py-0.5 text-xs font-bold uppercase text-brand-800">{activeRun.current_node}</span>
                </div>
                <div className="space-y-1">
                  {activeRun.checkpoints.map((cp) => (
                    <div key={cp.step} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-xs font-mono">
                      <span>Step {cp.step}: {cp.node}</span>
                    </div>
                  ))}
                </div>
                {activeRun.current_node === 'awaiting_human_approval' && (
                  <div className="flex gap-2 pt-2">
                    <button type="button" onClick={() => decideAgent(true)} className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-bold text-white">Approve &amp; Execute Write Tool</button>
                    <button type="button" onClick={() => decideAgent(false)} className="flex-1 rounded-xl bg-red-600 py-2 text-xs font-bold text-white">Reject &amp; Escalate</button>
                  </div>
                )}
                {activeRun.outcome && (
                  <pre className="overflow-auto rounded-xl bg-slate-900 p-3 text-xs text-emerald-300">{JSON.stringify(activeRun.outcome, null, 2)}</pre>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'logs' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <p className="border-b border-slate-100 px-4 py-3 text-sm font-bold">AI Request Metadata (No Secrets)</p>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 uppercase text-slate-500">
                <tr><th className="px-3 py-2">Role</th><th className="px-3 py-2">Provider</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Latency</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {(aiQuery.data?.data ?? []).map((l) => (
                  <tr key={l.id}><td className="px-3 py-2">{l.userRole}</td><td className="px-3 py-2">{l.provider}</td><td className="px-3 py-2 font-bold">{l.status}</td><td className="px-3 py-2">{l.latencyMs}ms</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <p className="border-b border-slate-100 px-4 py-3 text-sm font-bold">Security &amp; Audit Trail</p>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 uppercase text-slate-500">
                <tr><th className="px-3 py-2">Action</th><th className="px-3 py-2">Entity</th><th className="px-3 py-2">Role</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {(auditQuery.data?.data ?? []).map((a) => (
                  <tr key={a.id}><td className="px-3 py-2 font-bold">{a.action}</td><td className="px-3 py-2">{a.entity_type}</td><td className="px-3 py-2">{a.actor_role || 'system'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
