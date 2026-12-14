import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  filtersToParams,
  type ApiError,
  type ForecastSeries,
  type ForecastSummary,
  type EditionsResponse,
  type Filters,
  type MarketingResponse,
  type MarketsResponse,
  type MetaResponse,
  type OverviewResponse,
  type PlatformsResponse,
  type PricingResponse,
  type RetailResponse,
  type TimingResponse,
} from '@atlas/shared';

interface Sections {
  overview: OverviewResponse;
  markets: MarketsResponse;
  platforms: PlatformsResponse;
  editions: EditionsResponse;
  retail: RetailResponse;
  marketing: MarketingResponse;
  timing: TimingResponse;
  pricing: PricingResponse;
}
export type Section = keyof Sections;

export const STATIC = import.meta.env.VITE_STATIC === '1';

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  if (STATIC) {
    // Yield a frame so the previous view paints before a scan blocks the main thread.
    await new Promise((r) => setTimeout(r, 0));
    const { localApi } = await import('./local');
    return localApi(url) as Promise<T>;
  }
  const r = await fetch(url, { signal });
  if (!r.ok) {
    const body = (await r.json().catch(() => ({ error: r.statusText }))) as ApiError;
    throw new Error(body.error ?? `Request failed (${r.status})`);
  }
  return r.json() as Promise<T>;
}

export function useMeta() {
  return useQuery({ queryKey: ['meta'], queryFn: ({ signal }) => getJson<MetaResponse>('/api/meta', signal), staleTime: Infinity });
}

export function useForecastSummary() {
  return useQuery({ queryKey: ['forecast-summary'], queryFn: ({ signal }) => getJson<ForecastSummary>('/api/forecast/summary', signal), staleTime: Infinity, retry: false });
}

export function useForecastSeries(segment: string | null) {
  return useQuery({
    queryKey: ['forecast-series', segment],
    queryFn: ({ signal }) => getJson<ForecastSeries>(`/api/forecast/series?segment=${encodeURIComponent(segment!)}`, signal),
    enabled: segment !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

/** One query per dashboard section. Previous data stays on screen while a new filter set loads, like a BI tool. */
export function useSection<S extends Section>(section: S, filters: Filters) {
  const qs = filtersToParams(filters).toString();
  return useQuery({
    queryKey: [section, qs],
    queryFn: ({ signal }) => getJson<Sections[S]>(`/api/${section}${qs ? `?${qs}` : ''}`, signal),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}
