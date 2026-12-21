'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Star, ShoppingBag, AlertTriangle } from 'lucide-react';
import { apiFetch, FALLBACK_PRODUCT_IMAGE, formatMoney } from '@/lib/api';
import { useAuth } from '@/components/Providers';

interface ProductDetail {
  id: string;
  slug: string;
  title: string;
  description: string;
  brand: string;
  sellerName: string;
  categoryName: string;
  ratingAvg: number;
  reviewCount: number;
  imageUrl: string | null;
  variants: Array<{
    id: string;
    sku: string;
    title: string;
    priceCents: number;
    compareAtCents: number | null;
    onHandQty: number;
    reservedQty: number;
    availableQty: number;
  }>;
  reviews: Array<{
    id: string;
    rating: number;
    title: string;
    comment: string;
    isVerified: number;
    authorName: string;
  }>;
}

export default function ProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = use(params);
  const { user } = useAuth();
  const qc = useQueryClient();
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [qty, setQty] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [revRating, setRevRating] = useState(5);
  const [revTitle, setRevTitle] = useState('');
  const [revComment, setRevComment] = useState('');
  const [revNotice, setRevNotice] = useState<string | null>(null);
  const [revError, setRevError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['product', slug],
    queryFn: () => apiFetch<ProductDetail>(`/products/${slug}`),
  });

  const product = query.data?.data;
  const activeVariant =
    product?.variants.find((v) => v.id === selectedVariantId) ?? product?.variants[0];

  async function addToCart() {
    if (!activeVariant) return;
    setError(null);
    setNotice(null);
    if (!user) {
      setError('Please sign in first to add items to your cart.');
      return;
    }
    try {
      await apiFetch('/cart/items', {
        method: 'POST',
        body: JSON.stringify({ variantId: activeVariant.id, qty }),
      });
      setNotice(`Added ${qty} × ${activeVariant.sku} to your cart.`);
      qc.invalidateQueries({ queryKey: ['cart'] });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function submitReview(e: React.FormEvent) {
    e.preventDefault();
    if (!product) return;
    setRevError(null);
    setRevNotice(null);
    if (!user) {
      setRevError('Please sign in to submit a review.');
      return;
    }
    try {
      await apiFetch(`/products/${product.id}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          rating: revRating,
          title: revTitle.trim(),
          comment: revComment.trim(),
        }),
      });
      setRevTitle('');
      setRevComment('');
      setRevNotice('Review published! Thank you for your feedback.');
      qc.invalidateQueries({ queryKey: ['product', slug] });
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      setRevError((err as Error).message);
    }
  }

  if (query.isLoading) {
    return <div className="h-96 animate-pulse rounded-3xl bg-white" />;
  }
  if (!product) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-slate-600">Product not found.</p>
        <Link href="/" className="mt-4 inline-block text-sm font-semibold text-brand-600">
          Back to storefront
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-10">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" /> Back to catalog
      </Link>

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <img
            src={product.imageUrl || FALLBACK_PRODUCT_IMAGE}
            alt={product.title}
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).src = FALLBACK_PRODUCT_IMAGE;
            }}
            className="aspect-square w-full object-cover"
          />
        </div>

        <div className="space-y-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-600">
              {product.categoryName} · Sold by {product.sellerName}
            </p>
            <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-slate-900">
              {product.title}
            </h1>
            <div className="mt-2 flex items-center gap-2 text-sm text-slate-600">
              <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
              <span className="font-semibold text-slate-900">{product.ratingAvg.toFixed(1)}</span>
              <span>({product.reviewCount} reviews)</span>
            </div>
          </div>

          <p className="text-sm leading-relaxed text-slate-600">{product.description}</p>

          {activeVariant && (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-baseline gap-3">
                <span className="text-3xl font-extrabold text-slate-900">
                  {formatMoney(activeVariant.priceCents)}
                </span>
                {activeVariant.compareAtCents && (
                  <span className="text-sm text-slate-400 line-through">
                    {formatMoney(activeVariant.compareAtCents)}
                  </span>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Select Variant / SKU
                </p>
                <div className="flex flex-wrap gap-2">
                  {product.variants.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedVariantId(v.id)}
                      className={`rounded-xl border px-3.5 py-2 text-left text-xs transition ${
                        v.id === activeVariant.id
                          ? 'border-brand-600 bg-brand-50 text-brand-800 ring-1 ring-brand-600'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-bold">{v.title}</div>
                      <div className="font-mono text-[10px] text-slate-500">{v.sku}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs text-slate-600">
                <span>On hand: <strong className="text-slate-900">{activeVariant.onHandQty}</strong></span>
                <span>Reserved: <strong className="text-amber-700">{activeVariant.reservedQty}</strong></span>
                <span>
                  Available:{' '}
                  <strong className={activeVariant.availableQty <= 1 ? 'text-red-600' : 'text-emerald-700'}>
                    {activeVariant.availableQty}
                  </strong>
                </span>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, activeVariant.availableQty)}
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
                  aria-label="Quantity"
                  className="w-20 rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-semibold"
                />
                <button
                  type="button"
                  disabled={activeVariant.availableQty < 1}
                  onClick={addToCart}
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-3 text-sm font-bold text-white transition hover:bg-brand-700 disabled:bg-slate-300"
                >
                  <ShoppingBag className="h-4 w-4" />
                  {activeVariant.availableQty < 1 ? 'Out of stock' : 'Add to Cart'}
                </button>
              </div>

              {notice && (
                <div className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-xs font-medium text-emerald-800">
                  <CheckCircle2 className="h-4 w-4" /> {notice}{' '}
                  <Link href="/cart" className="ml-auto underline">Go to cart</Link>
                </div>
              )}
              {error && (
                <div className="flex items-center gap-2 rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700">
                  <AlertTriangle className="h-4 w-4" /> {error}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Reviews + Submit Form */}
      <section className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <h2 className="text-xl font-bold text-slate-900">Customer Reviews</h2>
          {product.reviews.length === 0 ? (
            <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
              No reviews yet for this product. Be the first to share your experience!
            </p>
          ) : (
            <div className="space-y-3">
              {product.reviews.map((r) => (
                <div key={r.id} className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900">{r.title}</span>
                    <span className="text-xs font-semibold text-amber-600">{'★'.repeat(r.rating)}</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{r.comment}</p>
                  <p className="mt-3 text-xs text-slate-400">
                    {r.authorName} {r.isVerified ? '· Verified Buyer' : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={submitReview} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm h-fit">
          <h3 className="text-base font-bold text-slate-900">Write a Review</h3>
          <div>
            <label className="text-xs font-semibold text-slate-600">Rating</label>
            <select
              value={revRating}
              onChange={(e) => setRevRating(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            >
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>{n} Star{n > 1 ? 's' : ''}</option>
              ))}
            </select>
          </div>
          <input
            required
            minLength={2}
            placeholder="Review headline"
            value={revTitle}
            onChange={(e) => setRevTitle(e.target.value)}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <textarea
            required
            minLength={4}
            rows={3}
            placeholder="Share what you liked or disliked..."
            value={revComment}
            onChange={(e) => setRevComment(e.target.value)}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          {revNotice && <p className="rounded-xl bg-emerald-50 p-2.5 text-xs text-emerald-700">{revNotice}</p>}
          {revError && <p className="rounded-xl bg-red-50 p-2.5 text-xs text-red-700">{revError}</p>}
          <button
            type="submit"
            className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-bold text-white hover:bg-brand-600"
          >
            Submit Review
          </button>
        </form>
      </section>
    </div>
  );
}
