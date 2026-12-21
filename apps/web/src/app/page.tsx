'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Search, Star, Sparkles, ShieldCheck, Zap, ArrowRight } from 'lucide-react';
import { apiFetch, formatMoney } from '@/lib/api';

interface ProductCard {
  id: string;
  slug: string;
  title: string;
  brand: string;
  sellerName: string;
  categorySlug: string;
  categoryName: string;
  minPriceCents: number;
  ratingAvg: number;
  reviewCount: number;
  availableStock: number;
  imageUrl: string | null;
}

interface RecommendationPayload {
  strategy: string;
  explainableReason: string;
  items: Array<{
    id: string;
    slug: string;
    title: string;
    brand: string;
    categorySlug: string;
    minPriceCents: number;
    ratingAvg: number;
    imageUrl: string | null;
    reason?: string;
  }>;
}

export default function StorefrontPage() {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('featured');

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<Array<{ id: string; slug: string; name: string }>>('/categories'),
  });

  const productsQuery = useQuery({
    queryKey: ['products', search, category, sort],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (category) qs.set('category', category);
      if (sort) qs.set('sort', sort);
      return apiFetch<ProductCard[]>(`/products?${qs.toString()}`);
    },
  });

  const recQuery = useQuery({
    queryKey: ['recommendations', category],
    queryFn: () =>
      apiFetch<RecommendationPayload>(
        `/recommendations?limit=4${category ? `&category=${encodeURIComponent(category)}` : ''}`,
      ),
  });

  const products = productsQuery.data?.data ?? [];
  const categories = categoriesQuery.data?.data ?? [];
  const recs = recQuery.data?.data;

  return (
    <div className="space-y-10">
      {/* Hero */}
      <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-brand-900 to-brand-700 p-8 text-white shadow-lg sm:p-12">
        <div className="max-w-2xl space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium backdrop-blur">
            <ShieldCheck className="h-3.5 w-3.5" /> Multi-Vendor · Atomic Stock Locks · Sandbox Payments
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-5xl">
            Curated tech &amp; workspace essentials from verified sellers.
          </h1>
          <p className="text-sm text-blue-100 sm:text-base">
            Every checkout reserves inventory atomically to prevent overselling. Use promo{' '}
            <code className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-xs">WELCOME10</code>{' '}
            (10% off $50+) or{' '}
            <code className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-xs">SAVE25</code>{' '}
            ($25 off $150+).
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/products/pulse-reference-speaker-limited"
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-bold text-slate-900 transition hover:bg-blue-50"
            >
              <Zap className="h-4 w-4 text-amber-500" /> Try Last-Item Concurrency Demo
            </Link>
            <Link
              href="/seller"
              className="inline-flex items-center gap-2 rounded-xl border border-white/30 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white/10"
            >
              Open Seller Portal <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* Search & Filters */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search products, brands, or descriptions..."
            aria-label="Search products"
            className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none focus:border-brand-500"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Sort products"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none focus:border-brand-500"
          >
            <option value="featured">Featured</option>
            <option value="price_asc">Price: Low to High</option>
            <option value="price_desc">Price: High to Low</option>
            <option value="rating">Top Rated</option>
          </select>
        </div>
      </section>

      {/* Catalog Grid */}
      <section aria-label="Product catalog" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">Marketplace Catalog</h2>
          <span className="text-xs font-medium text-slate-500">
            {products.length} active listing{products.length === 1 ? '' : 's'}
          </span>
        </div>

        {productsQuery.isLoading ? (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white" />
            ))}
          </div>
        ) : productsQuery.isError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
            Unable to load products. Make sure the MarketSphere API is running on port 4000.
          </div>
        ) : products.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No products matched your current filter.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {products.map((p) => (
              <Link
                key={p.id}
                href={`/products/${p.slug}`}
                className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
                  {p.imageUrl && (
                    <img
                      src={p.imageUrl}
                      alt={p.title}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  )}
                  <span
                    className={`absolute right-2.5 top-2.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      p.availableStock === 0
                        ? 'bg-red-600 text-white'
                        : p.availableStock <= 2
                          ? 'bg-amber-500 text-white'
                          : 'bg-white/95 text-slate-700 shadow-sm'
                    }`}
                  >
                    {p.availableStock === 0
                      ? 'Out of stock'
                      : p.availableStock === 1
                        ? 'Only 1 left!'
                        : `${p.availableStock} in stock`}
                  </span>
                </div>
                <div className="flex flex-1 flex-col p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-600">
                    {p.categoryName} · {p.sellerName}
                  </p>
                  <h3 className="mt-1 line-clamp-2 text-sm font-bold text-slate-900 group-hover:text-brand-700">
                    {p.title}
                  </h3>
                  <div className="mt-auto flex items-center justify-between pt-4">
                    <span className="text-lg font-extrabold text-slate-900">
                      {formatMoney(p.minPriceCents)}
                    </span>
                    <span className="flex items-center gap-1 text-xs font-medium text-slate-600">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                      {p.ratingAvg.toFixed(1)} ({p.reviewCount})
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Explainable Recommendations */}
      {recs && recs.items.length > 0 && (
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-brand-600" />
              <h2 className="text-lg font-bold text-slate-900">Recommended for You</h2>
            </div>
            <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700">
              {recs.explainableReason}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {recs.items.map((item) => (
              <Link
                key={item.id}
                href={`/products/${item.slug}`}
                className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 transition hover:border-brand-300 hover:bg-brand-50/40"
              >
                {item.imageUrl && (
                  <img
                    src={item.imageUrl}
                    alt={item.title}
                    className="h-14 w-14 rounded-lg object-cover"
                  />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{item.title}</p>
                  <p className="text-xs font-bold text-brand-700">
                    {formatMoney(item.minPriceCents)}
                  </p>
                  {item.reason && (
                    <p className="truncate text-[11px] text-slate-500">{item.reason}</p>
                  )}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
