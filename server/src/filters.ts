import { z } from 'zod';
import { DIMENSIONS, type Dimension, type Filters, type MetaResponse } from '@atlas/shared';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use yyyy-mm-dd');
const list = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]))
  .pipe(z.array(z.string().min(1).max(120)).max(200));

export const FilterSchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    platform: list,
    edition: list,
    region: list,
    country: list,
    retailer: list,
    channel: list,
  })
  .strict()
  .refine((f) => !f.from || !f.to || f.from <= f.to, { message: '`from` must be on or before `to`', path: ['from'] });

/** Parse a raw querystring object and check every value against the known dimension members. */
export function parseFilters(query: unknown, meta: MetaResponse): Filters {
  const f = FilterSchema.parse(query ?? {});
  const allowed: Record<Dimension, Set<string>> = {
    platform: new Set(meta.platforms),
    edition: new Set(meta.editions),
    region: new Set(meta.regions),
    country: new Set(meta.countries.map((c) => c.iso3)),
    retailer: new Set(meta.retailers.map((r) => r.name)),
    channel: new Set(meta.channels.map((c) => c.name)),
  };
  for (const d of DIMENSIONS) {
    const bad = f[d].filter((v) => !allowed[d].has(v));
    if (bad.length) throw new z.ZodError([{ code: 'custom', path: [d], message: `Unknown ${d}: ${bad.join(', ')}` }]);
  }
  return f;
}

const COLUMN: Record<Dimension, string> = {
  platform: 'platform',
  edition: 'edition',
  region: 'region',
  country: 'iso3',
  retailer: 'retailer',
  channel: 'channel',
};

export type FilterKey = Dimension | 'date';

export interface Where { sql: string; params: unknown[] }

/**
 * Build a parameterised WHERE clause.
 * `omit` drops filters for the dimension a chart is broken down by, so that chart keeps showing
 * every member (with the selection highlighted on the client), the way BI tools cross-highlight.
 * `only` limits filtering to the columns a table actually has (country_day has no platform, for example).
 */
export function buildWhere(
  f: Filters,
  opts: { omit?: FilterKey[]; only?: FilterKey[]; alias?: string } = {},
): Where {
  const use = (k: FilterKey) => !opts.omit?.includes(k) && (!opts.only || opts.only.includes(k));
  const a = opts.alias ? `${opts.alias}.` : '';
  const parts: string[] = [];
  const params: unknown[] = [];
  if (use('date') && f.from) { parts.push(`${a}date >= CAST(? AS DATE)`); params.push(f.from); }
  if (use('date') && f.to) { parts.push(`${a}date <= CAST(? AS DATE)`); params.push(f.to); }
  for (const d of DIMENSIONS) {
    if (!use(d) || f[d].length === 0) continue;
    parts.push(`${a}${COLUMN[d]} IN (${f[d].map(() => '?').join(', ')})`);
    params.push(...f[d]);
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

/** Targets exist per country-day only, so achievement is meaningful only without product or seller filters. */
export const targetsApply = (f: Filters) =>
  f.platform.length === 0 && f.edition.length === 0 && f.retailer.length === 0 && f.channel.length === 0;

/** Stable cache key: order-insensitive within each list. */
export function cacheKey(route: string, f: Filters): string {
  const norm = Object.fromEntries(DIMENSIONS.map((d) => [d, [...f[d]].sort()]));
  return `${route}|${f.from ?? ''}|${f.to ?? ''}|${JSON.stringify(norm)}`;
}
