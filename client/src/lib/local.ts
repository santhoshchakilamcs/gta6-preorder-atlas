/**
 * Serverless mode: the same API, answered in the browser.
 *
 * The static build (VITE_STATIC=1) cannot reach the Fastify + DuckDB server, so it downloads the
 * daily table as packed typed arrays (scripts/export_static.py) and runs each route's query as a
 * single scan over 2.5M rows. Responses have exactly the shapes of the server's, so every component
 * works unchanged. One difference: the hour-of-day chart follows the country, platform, edition and
 * channel filters, but not dates or retailers (the hourly cube has no such axes).
 */
import {
  PREORDER_OPEN,
  RELEASE_DATE,
  EMPTY_FILTERS as EMPTY,
  paramsToFilters,
  type EditionsResponse,
  type Filters,
  type ForecastSeries,
  type ForecastSummary,
  type MarketingResponse,
  type MarketsResponse,
  type MetaResponse,
  type OverviewResponse,
  type PlatformsResponse,
  type PricingResponse,
  type RetailResponse,
  type TimingResponse,
} from '@atlas/shared';

type Key = 'date' | 'platform' | 'edition' | 'region' | 'country' | 'retailer' | 'channel';
interface Opts { omit?: Key[]; only?: Key[] }

interface Meta {
  n: number; cols: [string, string][]; date0: string; ndays: number;
  countries: { iso3: string; name: string; region: string; gamers: number; consolePct: number; vatPct: number; potential: number; potentialCat: string }[];
  platforms: string[]; editions: string[];
  retailers: { name: string; type: string; salesChannel: string }[];
  channels: { name: string; type: string }[];
  rc: [number, number][]; rates: number[]; price: number[]; vat: number[];
  pricing: { iso3: string; name: string; region: string; edition: string; finalPrice: number; vatAmount: number }[];
  campaigns: { name: string; type: string; start: string; end: string; intensity: string; reach: number; engagementPct: number }[];
  events: MetaResponse['events'];
  windows: MetaResponse['windows'];
  hours: [number, number, number, number, number, number][]; // hour, country, pe, channel, orders, units
  countryDay: [number, number, number, number][]; // day, country, target, generated
}

const BASE = import.meta.env.BASE_URL;
const DAY = 86_400_000;
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Fetch text while reporting bytes received (static hosts often send no Content-Length). */
async function fetchText(url: string, onBytes?: (n: number) => void): Promise<string> {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`Could not load ${url} (${r.status})`);
  const reader = r.body.getReader(), parts: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); seen += value.byteLength; onBytes?.(seen);
  }
  return new TextDecoder().decode(await new Blob(parts).arrayBuffer());
}

/** rows.json holds the gzipped column blob as base64 pieces; join, decode and gunzip it. */
async function loadRows(url: string, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const pieces = JSON.parse(await fetchText(url, onBytes)) as string[];
  // Each piece is padded base64 on its own, so decode them one at a time.
  const parts = pieces.map((p) => { const s = atob(p), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; });
  return new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Download progress, for the loading screen. */
export const progress = { bytes: 0, listeners: new Set<() => void>() };

type Key16 = Uint16Array;
/** Sums per group from one pass: units, revenue, cancelled units, transactions, VAT, and whether any row landed. */
interface Groups { u: Float64Array; g: Float64Array; x: Float64Array; t: Float64Array; v: Float64Array; has: Uint8Array }

class Engine {
  d: Uint16Array; c: Uint8Array; pe: Uint8Array; rc: Uint16Array; u: Uint16Array; t: Uint8Array; x: Uint16Array;
  // Derived per-row keys, built once so every query is a tight group-by over typed arrays.
  // All group keys share one array type so the group-by loop stays monomorphic for the JIT.
  cpe: Uint16Array; plat: Uint16Array; ret: Uint16Array; ch: Uint16Array; dp: Uint16Array; c16: Uint16Array; pe16: Uint16Array; zero: Uint16Array;
  dates: string[]; dayMs: number[]; dow: Uint8Array; month: string[]; monthIdx: Uint16Array;
  np: number; ne: number; nc: number; npe: number; price: Float64Array; vat: Float64Array; rate: Float64Array;
  regions: string[]; cRegion: Uint8Array; rcRet: Uint8Array; rcCh: Uint8Array;
  private cache = new Map<string, { idx: Uint32Array | null; a: number; b: number }>();

  constructor(public m: Meta, buf: ArrayBuffer) {
    let off = 0;
    const take = <T>(Ctor: { new (b: ArrayBuffer, o: number, n: number): T; BYTES_PER_ELEMENT: number }) => {
      const a = new Ctor(buf, off, m.n); off += m.n * Ctor.BYTES_PER_ELEMENT; return a;
    };
    this.d = take(Uint16Array); this.c = take(Uint8Array); this.pe = take(Uint8Array); this.rc = take(Uint16Array);
    this.u = take(Uint16Array); this.t = take(Uint8Array); this.x = take(Uint16Array);
    const t0 = Date.parse(m.date0 + 'T00:00:00Z');
    this.dayMs = Array.from({ length: m.ndays }, (_, i) => t0 + i * DAY);
    this.dates = this.dayMs.map((ms) => new Date(ms).toISOString().slice(0, 10));
    this.dow = Uint8Array.from(this.dayMs, (ms) => new Date(ms).getUTCDay());
    this.month = [...new Set(this.dates.map((s) => s.slice(0, 7)))];
    this.monthIdx = Uint16Array.from(this.dates, (s) => this.month.indexOf(s.slice(0, 7)));
    this.np = m.platforms.length; this.ne = m.editions.length; this.nc = m.countries.length; this.npe = this.np * this.ne;
    this.price = Float64Array.from(m.price); this.vat = Float64Array.from(m.vat); this.rate = Float64Array.from(m.rates);
    this.regions = [...new Set(m.countries.map((c) => c.region))].sort();
    this.cRegion = Uint8Array.from(m.countries, (c) => this.regions.indexOf(c.region));
    this.rcRet = Uint8Array.from(m.rc, (p) => p[0]); this.rcCh = Uint8Array.from(m.rc, (p) => p[1]);
    const n = m.n;
    this.cpe = new Uint16Array(n); this.plat = new Uint16Array(n); this.ret = new Uint16Array(n); this.ch = new Uint16Array(n); this.dp = new Uint16Array(n);
    this.c16 = Uint16Array.from(this.c); this.pe16 = Uint16Array.from(this.pe); this.zero = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      const p = (this.pe[i] / this.ne) | 0;
      this.cpe[i] = this.c[i] * this.npe + this.pe[i]; this.plat[i] = p;
      this.ret[i] = this.rcRet[this.rc[i]]; this.ch[i] = this.rcCh[this.rc[i]]; this.dp[i] = this.d[i] * this.np + p;
    }
  }

  day(s: string) { return Math.round((Date.parse(s + 'T00:00:00Z') - this.dayMs[0]) / DAY); }

  /** Compile filters into lookup tables over each packed column. */
  compile(f: Filters, o: Opts = {}) {
    const use = (k: Key) => !o.omit?.includes(k) && (!o.only || o.only.includes(k));
    const set = (k: Key, vals: string[]) => (use(k) && vals.length ? new Set(vals) : null);
    const reg = set('region', f.region), cty = set('country', f.country);
    const cOk = Uint8Array.from(this.m.countries, (c) => +((!reg || reg.has(c.region)) && (!cty || cty.has(c.iso3))));
    const pl = set('platform', f.platform), ed = set('edition', f.edition);
    const peOk = new Uint8Array(this.npe);
    this.m.platforms.forEach((p, i) => this.m.editions.forEach((e, j) => { peOk[i * this.ne + j] = +((!pl || pl.has(p)) && (!ed || ed.has(e))); }));
    const rt = set('retailer', f.retailer), ch = set('channel', f.channel);
    const rcOk = Uint8Array.from(this.m.rc, ([r, c]) => +((!rt || rt.has(this.m.retailers[r].name)) && (!ch || ch.has(this.m.channels[c].name))));
    const lo = use('date') && f.from ? this.day(f.from) : 0;
    const hi = use('date') && f.to ? this.day(f.to) : this.m.ndays - 1;
    return { cOk, peOk, rcOk, lo, hi, all: !reg && !cty && !pl && !ed && !rt && !ch };
  }

  /**
   * Rows passing the filters: a [a, b) slice of the day-sorted table, plus an index list when any
   * non-date filter applies. Cached, because one click asks for the same variants from several charts.
   */
  private rows(f: Filters, o: Opts) {
    const k = this.compile(f, o);
    const key = `${k.lo}-${k.hi}|${k.cOk.join('')}|${k.peOk.join('')}|${k.all ? '' : k.rcOk.join('')}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const a = this.firstRow(k.lo), b = this.firstRow(k.hi + 1);
    let idx: Uint32Array | null = null;
    if (!k.all) {
      const { c, pe, rc } = this, { cOk, peOk, rcOk } = k, tmp = new Uint32Array(b - a);
      let n = 0;
      for (let i = a; i < b; i++) if (cOk[c[i]] && peOk[pe[i]] && rcOk[rc[i]]) tmp[n++] = i;
      idx = tmp.slice(0, n);
    }
    const r = { idx, a, b };
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, r);
    return r;
  }
  private firstRow(day: number) {
    let a = 0, b = this.m.n;
    while (a < b) { const mid = (a + b) >> 1; if (this.d[mid] < day) a = mid + 1; else b = mid; }
    return a;
  }

  /** Group-by over the filtered rows. `key` maps each row to a group; null puts every row in group 0. */
  group(f: Filters, o: Opts, key: Key16 | null, n: number): Groups {
    const { idx, a, b } = this.rows(f, o);
    const U = new Float64Array(n), G = new Float64Array(n), X = new Float64Array(n), T = new Float64Array(n), V = new Float64Array(n), H = new Uint8Array(n);
    const { u, t, x, cpe, price, rate, vat } = this, K = key ?? this.zero;
    // Two plain loops (slice or index list) rather than one with a branch per row.
    if (idx) {
      for (let j = 0, len = idx.length; j < len; j++) {
        const i = idx[j], k = K[i], uu = u[i], p = cpe[i];
        U[k] += uu; G[k] += uu * price[p]; X[k] += uu * rate[x[i]]; T[k] += t[i]; V[k] += uu * vat[p]; H[k] = 1;
      }
    } else {
      for (let i = a; i < b; i++) {
        const k = K[i], uu = u[i], p = cpe[i];
        U[k] += uu; G[k] += uu * price[p]; X[k] += uu * rate[x[i]]; T[k] += t[i]; V[k] += uu * vat[p]; H[k] = 1;
      }
    }
    return { u: U, g: G, x: X, t: T, v: V, has: H };
  }

  targetsApply = (f: Filters) => f.platform.length + f.edition.length + f.retailer.length + f.channel.length === 0;

  /** Country-day target and generated units, per day, for the region and country filters only. */
  countryDay(f: Filters) {
    const { cOk } = this.compile(f, { only: ['region', 'country'] });
    const tg = new Float64Array(this.m.ndays), gen = new Float64Array(this.m.ndays), has = new Uint8Array(this.m.ndays);
    for (const [dd, cc, t, g] of this.m.countryDay) if (cOk[cc]) { tg[dd] += t; gen[dd] += g; has[dd] = 1; }
    return { tg, gen, has };
  }

  meta(): MetaResponse {
    const m = this.m, byPlat = this.group(EMPTY, {}, this.plat, this.np);
    return {
      dateMin: this.dates[0], dateMax: this.dates[this.dates.length - 1],
      platforms: [...m.platforms].sort((a, b) => byPlat.u[m.platforms.indexOf(b)] - byPlat.u[m.platforms.indexOf(a)]),
      editions: m.editions, regions: this.regions,
      countries: m.countries.map(({ iso3, name, region }) => ({ iso3, name, region })).sort((a, b) => a.name.localeCompare(b.name)),
      retailers: [...m.retailers].sort((a, b) => a.name.localeCompare(b.name)),
      channels: [...m.channels].sort((a, b) => a.name.localeCompare(b.name)),
      windows: m.windows, events: m.events,
    };
  }

  overview(f: Filters): OverviewResponse {
    const T = this.group(f, {}, null, 1);
    const totals = { u: T.u[0], g: T.g[0], t: T.t[0], x: T.x[0], v: T.v[0] };
    let achievement: number | null = null;
    if (this.targetsApply(f)) {
      const cd = this.countryDay(f);
      const lo = Math.max(this.day(PREORDER_OPEN), f.from ? this.day(f.from) : 0), hi = f.to ? this.day(f.to) : this.m.ndays - 1;
      let a = 0, b = 0;
      for (let dd = lo; dd <= hi; dd++) { a += cd.gen[dd]; b += cd.tg[dd]; }
      achievement = b > 0 ? a / b : null;
    }
    const D = this.group(f, { omit: ['date'] }, this.d, this.m.ndays);
    const daily = [];
    for (let dd = 0; dd < this.m.ndays; dd++) if (D.has[dd]) {
      const date = this.dates[dd];
      daily.push({ date, u: D.u[dd], g: D.g[dd], inRange: (!f.from || date >= f.from) && (!f.to || date <= f.to) });
    }
    return { totals, achievement, daily };
  }

  markets(f: Filters): MarketsResponse {
    const C = this.group(f, { omit: ['country'] }, this.c16, this.nc);
    const std = new Map(this.m.pricing.filter((p) => p.edition === 'Standard Edition').map((p) => [p.iso3, p.finalPrice]));
    const countries = this.m.countries.map((c, i) => ({
      iso3: c.iso3, name: c.name, region: c.region, u: C.u[i], g: C.g[i], x: C.x[i], gamers: c.gamers, consolePct: c.consolePct, vatPct: c.vatPct,
      potential: c.potential, potentialCat: c.potentialCat, stdPrice: std.get(c.iso3) ?? null,
    })).filter((r) => r.u > 0).sort((a, b) => b.u - a.u);
    const R = this.group(f, { omit: ['region', 'country'] }, this.c16, this.nc);
    const regions = this.regions.map((region, r) => {
      let u = 0, g = 0, n = 0;
      for (let i = 0; i < this.nc; i++) if (this.cRegion[i] === r && R.has[i]) { u += R.u[i]; g += R.g[i]; n++; }
      return { region, u, g, n };
    }).filter((r) => r.n > 0).sort((a, b) => b.g - a.g);
    return { countries, regions };
  }

  platforms(f: Filters): PlatformsResponse {
    const { np, ne, npe, nc } = this, o: Opts = { omit: ['platform'] };
    const G = this.group(f, o, this.cpe, nc * npe);
    const pu = new Float64Array(np), pg = new Float64Array(np), cu = new Float64Array(nc * np), cg = new Float64Array(nc * np), ctot = new Float64Array(nc);
    for (let c = 0; c < nc; c++) for (let k = 0; k < npe; k++) {
      const j = c * npe + k, p = (k / ne) | 0;
      pu[p] += G.u[j]; pg[p] += G.g[j]; cu[c * np + p] += G.u[j]; cg[c * np + p] += G.g[j]; ctot[c] += G.u[j];
    }
    const totals = this.m.platforms.map((platform, p) => ({ platform, u: pu[p], g: pg[p] })).filter((r) => r.u > 0).sort((a, b) => b.u - a.u);
    const M = this.group(f, o, this.dp, this.m.ndays * np);
    const nm = this.month.length, mu = new Float64Array(nm * np), mg = new Float64Array(nm * np);
    for (let dd = 0; dd < this.m.ndays; dd++) for (let p = 0; p < np; p++) { const m = this.monthIdx[dd]; mu[m * np + p] += M.u[dd * np + p]; mg[m * np + p] += M.g[dd * np + p]; }
    const monthly = [];
    for (let m = 0; m < nm; m++) for (let p = 0; p < np; p++) if (mu[m * np + p] > 0) monthly.push({ month: this.month[m], platform: this.m.platforms[p], u: mu[m * np + p], g: mg[m * np + p] });
    const top = [...ctot.keys()].filter((i) => ctot[i] > 0).sort((a, b) => ctot[b] - ctot[a]).slice(0, 15);
    const mix = top.flatMap((c) => this.m.platforms.map((platform, p) => ({ iso3: this.m.countries[c].iso3, name: this.m.countries[c].name, platform, u: cu[c * np + p], g: cg[c * np + p] })))
      .filter((r) => r.u > 0).sort((a, b) => b.u - a.u);
    return { totals, monthly, mix };
  }

  editions(f: Filters): EditionsResponse {
    const G = this.group(f, { omit: ['platform', 'edition'] }, this.pe16, this.npe);
    const cells = [];
    for (let k = 0; k < this.npe; k++) if (G.u[k] > 0) cells.push({ platform: this.m.platforms[(k / this.ne) | 0], edition: this.m.editions[k % this.ne], u: G.u[k], g: G.g[k], x: G.x[k] });
    return { cells };
  }

  retail(f: Filters): RetailResponse {
    const R = this.group(f, { omit: ['retailer'] }, this.ret, this.m.retailers.length);
    const retailers = this.m.retailers.map((r, i) => ({ name: r.name, type: r.type, salesChannel: r.salesChannel, u: R.u[i], g: R.g[i] }))
      .filter((r) => r.u > 0).sort((a, b) => b.u - a.u);
    const C = this.group(f, { omit: ['channel'] }, this.ch, this.m.channels.length);
    const channels = this.m.channels.map((c, i) => ({ name: c.name, type: c.type, units: C.u[i], orders: C.t[i], g: C.g[i] })).sort((a, b) => b.units - a.units);
    return { retailers, channels };
  }

  marketing(f: Filters): MarketingResponse {
    const S = this.group(f, { omit: ['date'] }, this.d, this.m.ndays), s = S.u, has = S.has;
    const cd = this.targetsApply(f) ? this.countryDay(f) : null;
    const campaigns = this.m.campaigns.map((c) => {
      const a = this.day(c.start), b = this.day(c.end);
      let su = 0, gen = 0, tg = 0, anyT = false;
      for (let dd = Math.max(0, a); dd <= Math.min(this.m.ndays - 1, b); dd++) {
        if (has[dd]) su += s[dd];
        if (cd && cd.has[dd]) { gen += cd.gen[dd]; tg += cd.tg[dd]; anyT = true; }
      }
      return { ...c, avgDaily: su / (b - a + 1), achievement: cd && anyT && tg > 0 ? gen / tg : null };
    });
    const events = this.m.events.map((e) => {
      const ed = this.day(e.date);
      let pre = 0, pn = 0, post = 0, qn = 0;
      for (let dd = ed - 7; dd <= ed + 2; dd++) {
        if (dd < 0 || dd >= this.m.ndays || !has[dd]) continue;
        if (dd < ed) { pre += s[dd]; pn++; } else { post += s[dd]; qn++; }
      }
      const p = pn ? pre / pn : 0, q = qn ? post / qn : 0;
      return { name: e.name, date: e.date, pre: p, post: q, lift: p > 0 ? q / p : null };
    });
    return { campaigns, events };
  }

  timing(f: Filters): TimingResponse {
    const rel = this.day(RELEASE_DATE);
    const D = this.group(f, {}, this.d, this.m.ndays);
    const wu = new Map<number, { u: number; g: number }>();
    const dowU = new Float64Array(7), dowG = new Float64Array(7), dowHas = new Uint8Array(7);
    for (let dd = 0; dd < this.m.ndays; dd++) if (D.has[dd]) {
      const w = this.dow[dd]; dowU[w] += D.u[dd]; dowG[w] += D.g[dd]; dowHas[w] = 1;
      const wk = Math.floor((rel - dd) / 7);
      if (wk > 60) continue;
      const r = wu.get(wk) ?? { u: 0, g: 0 }; r.u += D.u[dd]; r.g += D.g[dd]; wu.set(wk, r);
    }
    const weeks = [...wu.entries()].map(([weeksOut, r]) => ({ weeksOut, ...r })).sort((a, b) => b.weeksOut - a.weeksOut);
    const windows = this.m.windows.map((w) => {
      const a = this.day(w.start), b = this.day(w.end);
      let su = 0, sg = 0, n = 0;
      for (let dd = Math.max(0, a); dd <= Math.min(this.m.ndays - 1, b); dd++) if (D.has[dd]) { su += D.u[dd]; sg += D.g[dd]; n++; }
      return { name: w.name, start: w.start, end: w.end, phase: w.phase, days: b - a + 1, avgU: n ? su / n : 0, avgG: n ? sg / n : 0 };
    });
    const dow = [...Array(7).keys()].filter((w) => dowHas[w]).map((w) => ({ dow: DOW[w], u: dowU[w], g: dowG[w] }));
    const { cOk, peOk } = this.compile(f, { only: ['region', 'country', 'platform', 'edition'] });
    const ch = f.channel.length ? new Set(f.channel) : null;
    const ho = new Float64Array(24), hu = new Float64Array(24);
    for (const [h, cc, pe, chi, orders, units] of this.m.hours) {
      if (!cOk[cc] || !peOk[pe] || (ch && !ch.has(this.m.channels[chi].name))) continue;
      ho[h] += orders; hu[h] += units;
    }
    const hours = [...Array(24).keys()].filter((h) => ho[h] > 0).map((hour) => ({ hour, orders: ho[hour], units: hu[hour] }));
    return { weeks, windows, dow, hours };
  }

  pricing(f: Filters): PricingResponse {
    const reg = f.region.length ? new Set(f.region) : null;
    const rows = this.m.pricing.filter((p) => p.edition === 'Standard Edition' && (!reg || reg.has(p.region)))
      .map(({ iso3, name, region, finalPrice, vatAmount }) => ({ iso3, name, region, finalPrice, vatAmount }))
      .sort((a, b) => b.finalPrice - a.finalPrice);
    return { rows };
  }
}

let engine: Promise<Engine> | null = null;
function load(): Promise<Engine> {
  engine ??= (async () => {
    const [meta, rows] = await Promise.all([
      fetchText(`${BASE}static-data/meta.json`).then((t) => JSON.parse(t) as Meta),
      loadRows(`${BASE}static-data/rows.json`, (n) => { progress.bytes = n; progress.listeners.forEach((l) => l()); }),
    ]);
    return new Engine(meta, rows);
  })();
  engine.catch(() => { engine = null; });
  return engine;
}

interface RawForecasts extends Omit<ForecastSummary, 'scores'> {
  results: Record<string, { actual: ForecastSeries['actual']; forecasts: ForecastSeries['forecasts']; importance: ForecastSeries['importance'];
    metrics: Record<string, { folds: ForecastSummary['scores'][string][string]['folds']; fitSeconds: number; horizonMae: number[] }> }>;
}
let forecasts: Promise<RawForecasts> | null = null;
const loadForecasts = () => (forecasts ??= fetch(`${BASE}static-data/forecasts.json`).then((r) => {
  if (!r.ok) throw new Error('No forecasts in this build');
  return r.json() as Promise<RawForecasts>;
}));

/** Drop-in for fetch('/api/…'): parses the route and filters, and answers from the in-browser engine. */
export async function localApi(url: string): Promise<unknown> {
  const u = new URL(url, 'http://local');
  const route = u.pathname.replace(/^\/api\//, '');
  if (route === 'forecast/summary') {
    const { results, ...rest } = await loadForecasts();
    const scores: ForecastSummary['scores'] = {};
    for (const [sid, r] of Object.entries(results)) scores[sid] = Object.fromEntries(Object.entries(r.metrics).map(([m, v]) => [m, { folds: v.folds, fitSeconds: v.fitSeconds }]));
    return { ...rest, scores } satisfies ForecastSummary;
  }
  if (route === 'forecast/series') {
    const segment = u.searchParams.get('segment') ?? '';
    const r = (await loadForecasts()).results[segment];
    if (!r) throw new Error(`Unknown segment: ${segment}`);
    return { segment, actual: r.actual, forecasts: r.forecasts, importance: r.importance,
      horizonMae: Object.fromEntries(Object.entries(r.metrics).map(([m, v]) => [m, v.horizonMae])) } satisfies ForecastSeries;
  }
  const e = await load();
  const f = paramsToFilters(u.searchParams);
  switch (route) {
    case 'meta': return e.meta();
    case 'overview': return e.overview(f);
    case 'markets': return e.markets(f);
    case 'platforms': return e.platforms(f);
    case 'editions': return e.editions(f);
    case 'retail': return e.retail(f);
    case 'marketing': return e.marketing(f);
    case 'timing': return e.timing(f);
    case 'pricing': return e.pricing(f);
    default: throw new Error(`Unknown route: ${route}`);
  }
}
