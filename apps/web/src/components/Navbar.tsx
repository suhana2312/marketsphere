'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ShoppingBag,
  Sparkles,
  Store,
  ShieldCheck,
  Package,
  LogOut,
  User,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from './Providers';
import { AI_ENABLED } from '@/lib/api';

export function Navbar() {
  const { user, logout, setAiOpen } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navLinks = (
    <>
      <Link
        href="/"
        onClick={() => setMobileOpen(false)}
        className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
      >
        Storefront
      </Link>
      <Link
        href="/orders"
        onClick={() => setMobileOpen(false)}
        className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
      >
        <Package className="h-4 w-4" /> Orders
      </Link>
      <Link
        href="/seller"
        onClick={() => setMobileOpen(false)}
        className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
      >
        <Store className="h-4 w-4" /> Seller Portal
      </Link>
      <Link
        href="/admin"
        onClick={() => setMobileOpen(false)}
        className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
      >
        <ShieldCheck className="h-4 w-4" /> Admin
      </Link>
    </>
  );

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>

          <Link href="/" className="flex items-center gap-2 font-bold text-slate-900">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
              MS
            </span>
            <span className="text-lg tracking-tight">MarketSphere</span>
          </Link>

          <nav aria-label="Main navigation" className="hidden items-center gap-1 md:flex">
            {navLinks}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {AI_ENABLED && (
            <button
              type="button"
              onClick={() => setAiOpen(true)}
              className="flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-700 transition hover:bg-brand-100"
            >
              <Sparkles className="h-4 w-4" />
              <span className="hidden sm:inline">AI Assistant</span>
            </button>
          )}

          <Link
            href="/cart"
            aria-label="Shopping cart"
            className="flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
          >
            <ShoppingBag className="h-4 w-4" />
            <span className="hidden sm:inline">Cart</span>
          </Link>

          {user ? (
            <div className="flex items-center gap-2 pl-1">
              <div className="hidden text-right lg:block">
                <p className="text-xs font-semibold text-slate-900">{user.fullName}</p>
                <p className="text-[11px] uppercase tracking-wider text-slate-500">{user.role}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                aria-label="Sign out"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 text-slate-600 transition hover:bg-red-50 hover:text-red-600"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <Link
              href="/login"
              className="flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
            >
              <User className="h-4 w-4" /> <span className="hidden sm:inline">Sign in</span>
            </Link>
          )}
        </div>
      </div>

      {mobileOpen && (
        <nav
          aria-label="Mobile navigation"
          className="flex flex-col gap-1 border-t border-slate-200 bg-white px-4 py-3 md:hidden"
        >
          {navLinks}
        </nav>
      )}
    </header>
  );
}
