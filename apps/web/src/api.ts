import { useCallback, useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

type Options = { method?: string; body?: unknown; csv?: string };

export async function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const hasBody = opts.body !== undefined || opts.csv !== undefined;
  const res = await fetch('/api' + path, {
    method: opts.method ?? (hasBody ? 'POST' : 'GET'),
    headers: opts.csv !== undefined ? { 'content-type': 'text/csv' }
      : opts.body !== undefined ? { 'content-type': 'application/json' } : {},
    body: opts.csv ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('session-expired'));
    throw new ApiError(res.status, data.error ?? res.statusText, data.details);
  }
  return data as T;
}

/** Loads data on mount and whenever deps change; reload() refetches. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(() => {
    setLoading(true);
    load().then((d) => { setData(d); setError(undefined); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [load]);
  useEffect(reload, [reload]);
  return { data, error, loading, reload, setData };
}

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const p = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false);
  return p.length ? '?' + new URLSearchParams(p.map(([k, v]) => [k, String(v)])).toString() : '';
};

// Indian digit grouping everywhere: 1,23,45,678.50
const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

/** Amounts and rates: always two decimals. */
export const money = (n: number | null | undefined) => (n === null || n === undefined ? '' : inr2.format(n));

/** Quantities, MRP, counts: decimals only when present. */
export const num = (n: number | null | undefined) => (n === null || n === undefined ? '' : inr.format(n));

/** Large amounts in words, e.g. 12,34,567 -> "12.35 lakh", 2,50,00,000 -> "2.50 crore". */
export const inWords = (n: number) =>
  n >= 1e7 ? `${(n / 1e7).toFixed(2)} crore` : n >= 1e5 ? `${(n / 1e5).toFixed(2)} lakh` : '';

export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const todayIso = () => {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);  // IST
  return d.toISOString().slice(0, 10);
};

/** An item's two units (rule 18): the packaging, e.g. BOX, and the item pack inside it, e.g. 60 PAK. */
type Units = { unit?: string | null; content?: string | null; packaging?: string | null; pack?: string | null } | null | undefined;
export const packaging = (x: Units) => (x ? (x.packaging ?? x.unit ?? '') : '');
export const pack = (x: Units) => (x ? (x.pack ?? x.content ?? '') : '');
/** Both on one line where there's no room for two columns (labels, phone lists): "BOX · 60 PAK". */
export const packLine = (x: Units) => [packaging(x), pack(x)].filter(Boolean).join(' · ');
