export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:4000/api/v1';

export const AI_ENABLED = process.env.NEXT_PUBLIC_AI_ENABLED !== 'false';

export interface ApiEnvelope<T> {
  ok: boolean;
  requestId?: string;
  data: T;
  meta?: Record<string, number>;
  error?: { code: string; message: string; details?: unknown };
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  role: 'customer' | 'seller' | 'warehouse_operator' | 'support_agent' | 'admin';
  tenantId: string;
  sellerId?: string | null;
}

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('ms_access_token');
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<ApiEnvelope<T>> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['content-type'] && !headers['Content-Type']) {
    headers['content-type'] = 'application/json';
  }
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    cache: 'no-store',
  });
  const json = (await resp.json().catch(() => ({
    ok: false,
    error: { code: 'NETWORK_ERROR', message: 'Server is starting up or returned an invalid response. Please retry.' },
  }))) as ApiEnvelope<T>;

  if (!resp.ok || !json.ok) {
    throw new Error(json.error?.message || `Request failed (${resp.status})`);
  }
  return json;
}

export function formatMoney(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format((cents || 0) / 100);
}

export const FALLBACK_PRODUCT_IMAGE =
  'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=800&q=80';
