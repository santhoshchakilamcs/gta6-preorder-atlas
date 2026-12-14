/** Types shared by the API and the client. Every API response is one of the *Response types below. */

export const DIMENSIONS = ['platform', 'edition', 'region', 'country', 'retailer', 'channel'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Cross-filter state. Empty arrays mean "all". Dates are inclusive ISO yyyy-mm-dd. */
export interface Filters {
  from?: string;
  to?: string;
  platform: string[];
  edition: string[];
  region: string[];
  /** ISO3 country codes */
  country: string[];
  retailer: string[];
  channel: string[];
}

export const EMPTY_FILTERS: Filters = { platform: [], edition: [], region: [], country: [], retailer: [], channel: [] };

export const RELEASE_DATE = '2026-08-08';
export const PREORDER_OPEN = '2026-01-01';

/** Encode filters as URL search params (repeated keys for lists). Used by the client for API calls and for the page URL. */
export function filtersToParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  for (const d of DIMENSIONS) for (const v of [...f[d]].sort()) p.append(d, v);
  return p;
}

export function paramsToFilters(p: URLSearchParams): Filters {
  const f: Filters = { ...EMPTY_FILTERS, platform: [], edition: [], region: [], country: [], retailer: [], channel: [] };
  const from = p.get('from');
  const to = p.get('to');
  if (from) f.from = from;
  if (to) f.to = to;
  for (const d of DIMENSIONS) f[d] = p.getAll(d);
  return f;
}

/** Metrics totals: u = units, g = gross revenue USD (VAT incl.), t = transactions, x = cancelled units, v = VAT USD. */
export interface Totals { u: number; g: number; t: number; x: number; v: number }

export interface MetaResponse {
  dateMin: string;
  dateMax: string;
  platforms: string[];
  editions: string[];
  regions: string[];
  countries: { iso3: string; name: string; region: string }[];
  retailers: { name: string; type: string; salesChannel: string }[];
  channels: { name: string; type: string }[];
  windows: { name: string; start: string; end: string; phase: string }[];
  events: { name: string; type: string; date: string; attention: number; impact: number }[];
}

export interface OverviewResponse {
  totals: Totals;
  /** Generated units ÷ daily target since preorders opened. Null when a platform, edition, retailer or channel filter is set: targets exist only per country-day. */
  achievement: number | null;
  /** Full date range (the date filter is not applied) so the timeline can act as the date brush. */
  daily: { date: string; u: number; g: number; inRange: boolean }[];
}

export interface CountryRow {
  iso3: string; name: string; region: string;
  u: number; g: number; x: number;
  gamers: number; consolePct: number; vatPct: number;
  potential: number; potentialCat: string; stdPrice: number | null;
}
export interface MarketsResponse {
  /** Country filter is not applied here, so the map and table can show the selection in context. */
  countries: CountryRow[];
  /** Region filter is not applied here. */
  regions: { region: string; u: number; g: number; n: number }[];
}

export interface PlatformsResponse {
  totals: { platform: string; u: number; g: number }[];
  monthly: { month: string; platform: string; u: number; g: number }[];
  mix: { iso3: string; name: string; platform: string; u: number; g: number }[];
}

export interface EditionsResponse {
  cells: { platform: string; edition: string; u: number; g: number; x: number }[];
}

export interface RetailResponse {
  retailers: { name: string; type: string; salesChannel: string; u: number; g: number }[];
  channels: { name: string; type: string; units: number; orders: number; g: number }[];
}

export interface MarketingResponse {
  campaigns: { name: string; type: string; start: string; end: string; intensity: string; reach: number; engagementPct: number; avgDaily: number; achievement: number | null }[];
  events: { name: string; date: string; pre: number; post: number; lift: number | null }[];
}

export interface TimingResponse {
  weeks: { weeksOut: number; u: number; g: number }[];
  windows: { name: string; start: string; end: string; phase: string; days: number; avgU: number; avgG: number }[];
  dow: { dow: string; u: number; g: number }[];
  hours: { hour: number; orders: number; units: number }[];
}

export interface PricingResponse {
  rows: { iso3: string; name: string; region: string; finalPrice: number; vatAmount: number }[];
}

export interface ApiError { error: string; detail?: unknown }

// ---------------- Forecasting ----------------

export type ModelFamily = 'Baseline' | 'Statistical' | 'Machine learning' | 'Ensemble' | 'Benchmark';
export type MetricKey = 'mae' | 'rmse' | 'mape' | 'smape' | 'mase' | 'bias' | 'coverage' | 'skill';
export type FoldMetrics = Record<MetricKey, number | null>;

export interface ForecastModel { id: string; name: string; family: ModelFamily; description: string }
export interface ForecastFold { id: string; label: string; start: string; end: string }
export interface ForecastSegment { id: string; label: string; kind: 'all' | 'platform' | 'region' | 'edition' }

/** GET /api/forecast/summary: every model's backtest scores on every segment, without the series. */
export interface ForecastSummary {
  generatedAt: string;
  horizon: number;
  folds: ForecastFold[];
  models: ForecastModel[];
  segments: ForecastSegment[];
  scores: Record<string, Record<string, { folds: Record<string, FoldMetrics>; fitSeconds: number }>>;
}

export interface ForecastPath { mean: number[]; lo: number[] | null; hi: number[] | null; absErr: number[] }

/** GET /api/forecast/series?segment=…: actuals plus every model's out-of-sample forecast per fold. */
export interface ForecastSeries {
  segment: string;
  actual: { date: string; u: number }[];
  forecasts: Record<string, Record<string, ForecastPath>>;
  horizonMae: Record<string, number[]>;
  importance: { feature: string; gain: number }[] | null;
}
