'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiFetch, UserProfile } from '@/lib/api';

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  loading: boolean;
  setSession: (token: string, refreshToken: string, user: UserProfile) => void;
  logout: () => void;
  aiOpen: boolean;
  setAiOpen: (v: boolean) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside Providers');
  return ctx;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000, retry: 1 } },
      }),
  );
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('ms_access_token');
    const savedUser = localStorage.getItem('ms_user');
    if (saved && savedUser) {
      setToken(saved);
      try {
        setUser(JSON.parse(savedUser) as UserProfile);
      } catch {
        localStorage.removeItem('ms_user');
      }
      apiFetch<UserProfile>('/auth/me')
        .then((res) => setUser(res.data))
        .catch(() => {
          localStorage.removeItem('ms_access_token');
          localStorage.removeItem('ms_refresh_token');
          localStorage.removeItem('ms_user');
          setToken(null);
          setUser(null);
        })
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const setSession = (nextToken: string, refreshToken: string, nextUser: UserProfile) => {
    localStorage.setItem('ms_access_token', nextToken);
    localStorage.setItem('ms_refresh_token', refreshToken);
    localStorage.setItem('ms_user', JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
    queryClient.invalidateQueries();
  };

  const logout = () => {
    const rt = localStorage.getItem('ms_refresh_token');
    if (token) {
      apiFetch('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken: rt || undefined }),
      }).catch(() => {});
    }
    localStorage.removeItem('ms_access_token');
    localStorage.removeItem('ms_refresh_token');
    localStorage.removeItem('ms_user');
    setToken(null);
    setUser(null);
    queryClient.clear();
  };

  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider
        value={{ user, token, loading, setSession, logout, aiOpen, setAiOpen }}
      >
        {children}
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}
