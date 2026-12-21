'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, UserProfile } from '@/lib/api';
import { useAuth } from '@/components/Providers';

const DEMO_ACCOUNTS = [
  { label: 'Customer (Alice)', email: 'alice@customer.example', role: 'customer' },
  { label: 'Seller (Apex Gear)', email: 'maya@apexgear.example', role: 'seller' },
  { label: 'Seller (Nordic Home)', email: 'erik@nordichome.example', role: 'seller' },
  { label: 'Warehouse Operator', email: 'ops@warehouse.example', role: 'warehouse_operator' },
  { label: 'Support Agent', email: 'help@support.example', role: 'support_agent' },
  { label: 'Marketplace Admin', email: 'admin@marketsphere.example', role: 'admin' },
];

export default function LoginPage() {
  const router = useRouter();
  const { setSession } = useAuth();
  const [email, setEmail] = useState('alice@customer.example');
  const [password, setPassword] = useState('Password123!');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent, targetEmail = email, targetPassword = password) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        accessToken: string;
        refreshToken: string;
        user: UserProfile;
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail, password: targetPassword }),
      });
      setSession(res.data.accessToken, res.data.refreshToken, res.data.user);
      router.push(
        res.data.user.role === 'admin'
          ? '/admin'
          : res.data.user.role === 'seller'
            ? '/seller'
            : '/',
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <div className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-extrabold text-slate-900">Sign in to MarketSphere</h1>
        <p className="mt-1 text-sm text-slate-500">
          Synthetic evaluation accounts use password <code className="font-mono font-semibold">Password123!</code>
        </p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <div>
            <label className="text-xs font-semibold text-slate-600">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-600">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
          </div>
          {error && <p className="rounded-xl bg-red-50 p-3 text-xs text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-brand-600 py-3 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">
          Quick-Fill Synthetic Demo Roles
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {DEMO_ACCOUNTS.map((acct) => (
            <button
              key={acct.email}
              type="button"
              onClick={(e) => {
                setEmail(acct.email);
                setPassword('Password123!');
                submit(e, acct.email, 'Password123!');
              }}
              className="flex flex-col rounded-xl border border-slate-200 p-3 text-left transition hover:border-brand-400 hover:bg-brand-50/40"
            >
              <span className="text-sm font-bold text-slate-900">{acct.label}</span>
              <span className="font-mono text-xs text-slate-500">{acct.email}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
