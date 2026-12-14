import { format, utcFormat, utcParse } from 'd3';
import type { Measure } from './store';

const s3 = format('.3s');
export const fmtInt = format(',');
export const fmtPct = format('.1%');
export const sUnits = (v: number) => s3(v).replace('G', 'B');
export const sUSD = (v: number) => '$' + s3(v).replace('G', 'B');
export const usd2 = (v: number) => '$' + format(',.2f')(v);
export const byMeasure = (m: Measure) => (m === 'g' ? sUSD : sUnits);
export const measureLabel = (m: Measure) => (m === 'g' ? 'Revenue' : 'Units');

export const parseDate = utcParse('%Y-%m-%d') as (s: string) => Date;
export const fmtDate = utcFormat('%b %-d, %Y');
export const isoDate = utcFormat('%Y-%m-%d');

export const shortPlatform = (p: string) => (p === 'PlayStation 5' ? 'PS5' : p.startsWith('Xbox') ? 'Xbox' : p);
export const shortEdition = (e: string) => e.replace(' Edition', '');

export function linreg(points: [number, number][]) {
  const n = points.length;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of points) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  const m = sxy / sxx;
  return { m, b: my - m * mx, r: sxy / Math.sqrt(sxx * syy) };
}
