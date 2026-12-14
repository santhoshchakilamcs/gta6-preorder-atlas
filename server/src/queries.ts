import {
  PREORDER_OPEN,
  RELEASE_DATE,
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
  type Totals,
} from '@atlas/shared';
import type { Db } from './db.ts';
import { buildWhere, targetsApply } from './filters.ts';

const CD_KEYS = ['date', 'region', 'country'] as const; // columns country_day can filter on

export async function getMeta(db: Db): Promise<MetaResponse> {
  const col = async (sql: string) => (await db.all<{ v: string }>(sql)).map((r) => r.v);
  const [range] = await db.all<{ min: string; max: string }>('SELECT min(date) AS min, max(date) AS max FROM daily');
  return {
    dateMin: range.min,
    dateMax: range.max,
    platforms: await col('SELECT platform AS v FROM daily GROUP BY 1 ORDER BY sum(units) DESC'),
    editions: await col(`SELECT edition AS v FROM daily GROUP BY 1 ORDER BY CASE WHEN v LIKE 'Standard%' THEN 1 WHEN v LIKE 'Deluxe%' THEN 2 ELSE 3 END`),
    regions: await col('SELECT region AS v FROM countries GROUP BY 1 ORDER BY 1'),
    countries: await db.all('SELECT iso3, name, region FROM countries ORDER BY name'),
    retailers: await db.all('SELECT name, type, sales_channel AS salesChannel FROM retailers ORDER BY name'),
    channels: await db.all('SELECT name, type FROM channels ORDER BY name'),
    windows: await db.all('SELECT name, start_date AS start, end_date AS "end", phase FROM windows ORDER BY start_date'),
    events: await db.all('SELECT name, type, date, attention, impact FROM events ORDER BY date'),
  };
}

const SUMS = 'sum(units) AS u, sum(revenue) AS g';

export async function getOverview(db: Db, f: Filters): Promise<OverviewResponse> {
  const w = buildWhere(f);
  const [totals] = await db.all<Totals>(
    `SELECT coalesce(sum(units),0) AS u, coalesce(sum(revenue),0) AS g, coalesce(sum(txns),0) AS t,
            coalesce(sum(cancelled),0) AS x, coalesce(sum(vat),0) AS v FROM daily ${w.sql}`, w.params);

  let achievement: number | null = null;
  if (targetsApply(f)) {
    const cw = buildWhere(f, { only: [...CD_KEYS] });
    const extra = `${cw.sql ? cw.sql + ' AND' : 'WHERE'} date >= DATE '${PREORDER_OPEN}'`;
    const [r] = await db.all<{ a: number | null }>(`SELECT sum(generated) / nullif(sum(target), 0) AS a FROM country_day ${extra}`, cw.params);
    achievement = r.a;
  }

  const dw = buildWhere(f, { omit: ['date'] });
  const daily = await db.all<{ date: string; u: number; g: number }>(
    `SELECT date, ${SUMS} FROM daily ${dw.sql} GROUP BY date ORDER BY date`, dw.params);
  return {
    totals,
    achievement,
    daily: daily.map((d) => ({ ...d, inRange: (!f.from || d.date >= f.from) && (!f.to || d.date <= f.to) })),
  };
}

export async function getMarkets(db: Db, f: Filters): Promise<MarketsResponse> {
  const w = buildWhere(f, { omit: ['country'], alias: 'd' });
  const countries = await db.all<MarketsResponse['countries'][number]>(
    `WITH agg AS (SELECT d.iso3, sum(d.units) AS u, sum(d.revenue) AS g, sum(d.cancelled) AS x FROM daily d ${w.sql} GROUP BY 1)
     SELECT c.iso3, c.name, c.region, coalesce(a.u,0) AS u, coalesce(a.g,0) AS g, coalesce(a.x,0) AS x,
            c.gamers, c.console_pct AS consolePct, c.vat_pct AS vatPct, c.potential, c.potential_cat AS potentialCat,
            p.final_price AS stdPrice
     FROM countries c LEFT JOIN agg a USING (iso3)
     LEFT JOIN pricing p ON p.iso3 = c.iso3 AND p.edition = 'Standard Edition'
     WHERE a.u > 0 ORDER BY u DESC`, w.params);
  const rw = buildWhere(f, { omit: ['region', 'country'] });
  const regions = await db.all<MarketsResponse['regions'][number]>(
    `SELECT region, ${SUMS}, count(DISTINCT iso3) AS n FROM daily ${rw.sql} GROUP BY 1 ORDER BY g DESC`, rw.params);
  return { countries, regions };
}

export async function getPlatforms(db: Db, f: Filters): Promise<PlatformsResponse> {
  const w = buildWhere(f, { omit: ['platform'] });
  const totals = await db.all<PlatformsResponse['totals'][number]>(
    `SELECT platform, ${SUMS} FROM daily ${w.sql} GROUP BY 1 ORDER BY u DESC`, w.params);
  const monthly = await db.all<PlatformsResponse['monthly'][number]>(
    `SELECT strftime(date, '%Y-%m') AS month, platform, ${SUMS} FROM daily ${w.sql} GROUP BY ALL ORDER BY 1`, w.params);
  const mix = await db.all<PlatformsResponse['mix'][number]>(
    `WITH top AS (SELECT iso3 FROM daily ${w.sql} GROUP BY 1 ORDER BY sum(units) DESC LIMIT 15)
     SELECT d.iso3, c.name, d.platform, sum(d.units) AS u, sum(d.revenue) AS g
     FROM daily d JOIN top USING (iso3) JOIN countries c ON c.iso3 = d.iso3
     ${buildWhere(f, { omit: ['platform'], alias: 'd' }).sql}
     GROUP BY ALL ORDER BY u DESC`, [...w.params, ...w.params]);
  return { totals, monthly, mix };
}

export async function getEditions(db: Db, f: Filters): Promise<EditionsResponse> {
  const w = buildWhere(f, { omit: ['platform', 'edition'] });
  const cells = await db.all<EditionsResponse['cells'][number]>(
    `SELECT platform, edition, ${SUMS}, sum(cancelled) AS x FROM daily ${w.sql} GROUP BY ALL`, w.params);
  return { cells };
}

export async function getRetail(db: Db, f: Filters): Promise<RetailResponse> {
  const w = buildWhere(f, { omit: ['retailer'], alias: 'd' });
  const retailers = await db.all<RetailResponse['retailers'][number]>(
    `SELECT d.retailer AS name, r.type, r.sales_channel AS salesChannel, sum(d.units) AS u, sum(d.revenue) AS g
     FROM daily d JOIN retailers r ON r.name = d.retailer ${w.sql} GROUP BY ALL ORDER BY u DESC`, w.params);
  // Order counts come from the transaction file (one row per order); revenue from the daily table.
  const tw = buildWhere(f, { omit: ['channel'], alias: 't' });
  const dw = buildWhere(f, { omit: ['channel'] });
  const channels = await db.all<RetailResponse['channels'][number]>(
    `WITH o AS (SELECT t.channel, sum(t.units) AS units, count(*) AS orders FROM txns t ${tw.sql} GROUP BY 1),
          r AS (SELECT channel, sum(revenue) AS g FROM daily ${dw.sql} GROUP BY 1)
     SELECT c.name, c.type, coalesce(o.units,0) AS units, coalesce(o.orders,0) AS orders, coalesce(r.g,0) AS g
     FROM channels c LEFT JOIN o ON o.channel = c.name LEFT JOIN r ON r.channel = c.name
     ORDER BY units DESC`, [...tw.params, ...dw.params]);
  return { retailers, channels };
}

export async function getMarketing(db: Db, f: Filters): Promise<MarketingResponse> {
  const w = buildWhere(f, { omit: ['date'] });
  const series = `s AS (SELECT date, sum(units) AS u FROM daily ${w.sql} GROUP BY 1)`;
  const withTargets = targetsApply(f);
  const cw = buildWhere(f, { only: ['region', 'country'] });
  const tgt = withTargets
    ? `, t AS (SELECT date, sum(generated) AS gen, sum(target) AS tg FROM country_day ${cw.sql} GROUP BY 1)`
    : '';
  const campaigns = await db.all<MarketingResponse['campaigns'][number]>(
    `WITH ${series} ${tgt},
     cs AS (SELECT c.name, sum(s.u) AS su FROM campaigns c LEFT JOIN s ON s.date BETWEEN c.start_date AND c.end_date GROUP BY c.name)
     ${withTargets ? ', ct AS (SELECT c.name, sum(t.gen) / nullif(sum(t.tg), 0) AS a FROM campaigns c JOIN t ON t.date BETWEEN c.start_date AND c.end_date GROUP BY c.name)' : ''}
     SELECT c.name, c.type, c.start_date AS start, c.end_date AS "end", c.intensity, c.reach, c.engagement_pct AS engagementPct,
            coalesce(cs.su, 0) / (datediff('day', c.start_date, c.end_date) + 1) AS avgDaily,
            ${withTargets ? 'ct.a' : 'NULL'} AS achievement
     FROM campaigns c LEFT JOIN cs USING (name) ${withTargets ? 'LEFT JOIN ct USING (name)' : ''}
     ORDER BY c.start_date`, withTargets ? [...w.params, ...cw.params] : w.params);
  const events = await db.all<MarketingResponse['events'][number]>(
    `WITH ${series}
     SELECT e.name, any_value(e.date) AS date,
            coalesce(avg(s.u) FILTER (WHERE s.date < e.date), 0) AS pre,
            coalesce(avg(s.u) FILTER (WHERE s.date >= e.date), 0) AS post
     FROM events e LEFT JOIN s ON s.date BETWEEN e.date - 7 AND e.date + 2
     GROUP BY e.name, e.date ORDER BY e.date`, w.params);
  return { campaigns, events: events.map((e) => ({ ...e, lift: e.pre > 0 ? e.post / e.pre : null })) };
}

export async function getTiming(db: Db, f: Filters): Promise<TimingResponse> {
  const w = buildWhere(f);
  const weeks = await db.all<TimingResponse['weeks'][number]>(
    `SELECT floor(datediff('day', date, DATE '${RELEASE_DATE}') / 7)::INT AS weeksOut, ${SUMS}
     FROM daily ${w.sql} GROUP BY 1 HAVING weeksOut <= 60 ORDER BY 1 DESC`, w.params);
  const windows = await db.all<TimingResponse['windows'][number]>(
    `WITH s AS (SELECT date, sum(units) AS u, sum(revenue) AS g FROM daily ${w.sql} GROUP BY 1)
     SELECT wn.name, wn.start_date AS start, wn.end_date AS "end", wn.phase,
            datediff('day', wn.start_date, wn.end_date) + 1 AS days,
            coalesce(avg(s.u),0) AS avgU, coalesce(avg(s.g),0) AS avgG
     FROM windows wn LEFT JOIN s ON s.date BETWEEN wn.start_date AND wn.end_date
     GROUP BY ALL ORDER BY wn.start_date`, w.params);
  const dow = await db.all<TimingResponse['dow'][number]>(
    `SELECT dow, ${SUMS} FROM daily ${w.sql} GROUP BY 1`, w.params);
  const tw = buildWhere(f);
  const hours = await db.all<TimingResponse['hours'][number]>(
    `SELECT hour, count(*) AS orders, sum(units) AS units FROM txns ${tw.sql} GROUP BY 1 ORDER BY 1`, tw.params);
  return { weeks, windows, dow, hours };
}

export async function getPricing(db: Db, f: Filters): Promise<PricingResponse> {
  const w = buildWhere(f, { only: ['region'] });
  const rows = await db.all<PricingResponse['rows'][number]>(
    `SELECT iso3, name, region, final_price AS finalPrice, vat_amount AS vatAmount
     FROM pricing ${w.sql ? w.sql + ' AND' : 'WHERE'} edition = 'Standard Edition' ORDER BY finalPrice DESC`, w.params);
  return { rows };
}
