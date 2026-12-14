import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { EMPTY_FILTERS, type MarketsResponse, type OverviewResponse, type PlatformsResponse } from '@atlas/shared';
import { buildApp } from '../src/app.ts';
import { DB_PATH, Db, dbExists } from '../src/db.ts';
import { buildWhere, cacheKey } from '../src/filters.ts';

describe('buildWhere', () => {
  const f = { ...EMPTY_FILTERS, from: '2026-01-01', platform: ['PC', 'PlayStation 5'], country: ['USA'] };

  it('parameterises every value', () => {
    const w = buildWhere(f);
    expect(w.sql).toBe("WHERE date >= CAST(? AS DATE) AND platform IN (?, ?) AND iso3 IN (?)");
    expect(w.params).toEqual(['2026-01-01', 'PC', 'PlayStation 5', 'USA']);
  });
  it('omits the breakdown dimension for cross-highlighting', () => {
    expect(buildWhere(f, { omit: ['platform', 'date'] }).params).toEqual(['USA']);
  });
  it('restricts to the columns a table has', () => {
    expect(buildWhere(f, { only: ['country'], alias: 'c' }).sql).toBe('WHERE c.iso3 IN (?)');
  });
  it('is empty with no filters', () => {
    expect(buildWhere(EMPTY_FILTERS)).toEqual({ sql: '', params: [] });
  });
  it('builds order-insensitive cache keys', () => {
    expect(cacheKey('x', { ...EMPTY_FILTERS, platform: ['B', 'A'] })).toBe(cacheKey('x', { ...EMPTY_FILTERS, platform: ['A', 'B'] }));
  });
});

describe.skipIf(!dbExists())('API against the ingested database', () => {
  let app: FastifyInstance;
  beforeAll(async () => { app = await buildApp(new Db(DB_PATH, true)); });
  afterAll(async () => { await app.close(); });
  const get = async <T>(url: string) => {
    const r = await app.inject({ method: 'GET', url });
    return { status: r.statusCode, body: r.json() as T };
  };

  it('reconciles total units with the transaction file', async () => {
    const { body } = await get<OverviewResponse>('/api/overview');
    expect(body.totals.u).toBe(6_993_209);
    expect(body.totals.t).toBe(2_588_971);
    expect(body.achievement).toBeGreaterThan(0);
  });
  it('platform filters add up to the total', async () => {
    const all = (await get<OverviewResponse>('/api/overview')).body.totals.u;
    const plats = (await get<PlatformsResponse>('/api/platforms')).body.totals;
    let sum = 0;
    for (const p of plats) sum += (await get<OverviewResponse>(`/api/overview?platform=${encodeURIComponent(p.platform)}`)).body.totals.u;
    expect(sum).toBe(all);
  });
  it('drops achievement under a platform filter', async () => {
    const { body } = await get<OverviewResponse>('/api/overview?platform=PC');
    expect(body.achievement).toBeNull();
  });
  it('keeps every country on the map while a country is selected', async () => {
    const { body } = await get<MarketsResponse>('/api/markets?country=USA');
    expect(body.countries.length).toBeGreaterThan(50);
  });
  it('rejects unknown members and bad dates', async () => {
    expect((await get('/api/overview?platform=Dreamcast')).status).toBe(400);
    expect((await get('/api/overview?from=2026-13')).status).toBe(400);
    expect((await get('/api/overview?from=2026-05-01&to=2026-01-01')).status).toBe(400);
  });
  it('serves every section without error', async () => {
    for (const r of ['markets', 'platforms', 'editions', 'retail', 'marketing', 'timing', 'pricing']) {
      expect((await get(`/api/${r}?region=Europe&from=2026-01-01`)).status, r).toBe(200);
    }
  });
});
