'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  Search,
  Star,
  Sparkles,
  ShieldCheck,
  Zap,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, FALLBACK_PRODUCT_IMAGE, formatMoney } from '@/lib/api';

interface ProductCard {
  id: string;
  slug: string;
  title: string;
  description: string;
  brand: string;
  sellerId: string;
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
  const [sellerId, setSellerId] = useState('');
  const [maxPriceDollars, setMaxPriceDollars] = useState('');
  const [sort, setSort] = useState('featured');
  const [page, setPage] = useState(1);

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    retry: 2,
    queryFn: () => apiFetch<Array<{ id: string; slug: string; name: string }>>('/categories'),
  });

  const sellersQuery = useQuery({
    queryKey: ['public-sellers'],
    retry: 2,
    queryFn: () => apiFetch<Array<{ id: string; businessName: string; slug: string }>>('/sellers'),
  });

  const productsQuery = useQuery({
    queryKey: ['products', search, category, sellerId, maxPriceDollars, sort, page],
    retry: 2,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (category) qs.set('category', category);
      if (sellerId) qs.set('sellerId', sellerId);
      if (maxPriceDollars && Number(maxPriceDollars) > 0) {
        qs.set('maxPrice', String(Math.round(Number(maxPriceDollars) * 100)));
      }
      if (sort) qs.set('sort', sort);
      qs.set('page', String(page));
      qs.set('limit', '8');
      return apiFetch<ProductCard[]>(`/products?${qs.toString()}`);
    },
  });

  const recQuery = useQuery({
    queryKey: ['recommendations', category],
    retry: 1,
    queryFn: () =>
      apiFetch<RecommendationPayload>(
        `/recommendations?limit=4${category ? `&category=${encodeURIComponent(category)}` : ''}`,
      ),
  });

  const products = productsQuery.data?.data ?? [];
  const meta = productsQuery.data?.meta;
  const total = meta?.total ?? products.length;
  const totalPages = meta?.totalPages ?? 1;
  const categories = categoriesQuery.data?.data ?? [];
  const sellers = sellersQuery.data?.data ?? [];
  const recs = recQuery.data?.data;

  function resetFilters() {
    setSearch('');
    setCategory('');
    setSellerId('');
    setMaxPriceDollars('');
    setSort('featured');
    setPage(1);
  }

  return (
    <div className="space-y-8">
      {/* Hero */}
      <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-brand-900 to-brand-700 p-7 text-white shadow-lg sm:p-11">
        <div className="max-w-2xl space-y-4">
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
              <Zap className="h-4 w-4 text-amber-500" /> Last-Item Concurrency Demo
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
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search products, brands, or descriptions..."
              aria-label="Search products"
              className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by category"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
            >
              <option value="">All Categories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by seller"
              value={sellerId}
              onChange={(e) => {
                setSellerId(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
            >
              <option value="">All Sellers</option>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.businessName}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              placeholder="Max $"
              aria-label="Maximum price in USD"
              value={maxPriceDollars}
              onChange={(e) => {
                setMaxPriceDollars(e.target.value);
                setPage(1);
              }}
              className="w-24 rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-700"
            />
            <select
              aria-label="Sort products"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
            >
              <option value="featured">Featured</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="rating">Top Rated</option>
            </select>
            {(search || category || sellerId || maxPriceDollars) && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Catalog Grid */}
      <section aria-label="Product catalog" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">Marketplace Catalog</h2>
          <span className="text-xs font-medium text-slate-500">
            {total} active listing{total === 1 ? '' : 's'} · Page {page} of {totalPages}
          </span>
        </div>

        {productsQuery.isLoading ? (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              Loading marketplace catalog (first visit on free hosting may take ~30s to wake the API)…
            </p>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white" />
              ))}
            </div>
          </div>
        ) : productsQuery.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
            <span>Unable to load products right now ({(productsQuery.error as Error).message}).</span>
            <button
              type="button"
              onClick={() => productsQuery.refetch()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No products matched your current filter.{' '}
            <button type="button" onClick={resetFilters} className="font-semibold text-brand-600 underline">
              Reset filters
            </button>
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
                  <img
                    src={p.imageUrl || FALLBACK_PRODUCT_IMAGE}
                    alt={p.title}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = FALLBACK_PRODUCT_IMAGE;
                    }}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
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
                  <p className="mt-1 line-clamp-2 text-xs text-slate-500">{p.description}</p>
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

        {/* Pagination Controls */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </button>
            <span className="text-sm font-semibold text-slate-700">
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-40"
            >
              Next <ChevronRight className="h-4 w-4" />
            </button>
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
                <img
                  src={item.imageUrl || FALLBACK_PRODUCT_IMAGE}
                  alt={item.title}
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = FALLBACK_PRODUCT_IMAGE;
                  }}
                  className="h-14 w-14 rounded-lg object-cover"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{item.title}</p>
                  <p className="text-xs font-bold text-brand-700">{formatMoney(item.minPriceCents)}</p>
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
