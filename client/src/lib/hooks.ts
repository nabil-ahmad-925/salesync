'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api/client';

                                                                                                
export function useFetch<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<ApiError | Error | undefined>();
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn); fnRef.current = fn;
  const seq = useRef(0);
  const run = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try { const d = await fnRef.current(); if (mine === seq.current) { setData(d); setError(undefined); } }
    catch (e) { if (mine === seq.current) setError(e as Error); }
    finally { if (mine === seq.current) setLoading(false); }
  }, []);
                                                         
  useEffect(() => { void run(); }, deps);
  return { data, error, loading, reload: run, setData };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

                                                                                                                   
export function useRouteId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => { const parts = window.location.pathname.split('/').filter(Boolean); const fromQuery = new URLSearchParams(window.location.search).get('id'); setId(parts[1] && parts[1] !== '_' ? decodeURIComponent(parts[1]) : fromQuery); }, []);
  return id;
}
export const errorMessage = (e: unknown): string => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
