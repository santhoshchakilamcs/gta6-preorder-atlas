import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import type { ForecastSeries, ForecastSummary } from '@atlas/shared';
import { buildApp } from '../src/app.ts';
import { DB_PATH, Db, dbExists } from '../src/db.ts';
import { FORECAST_PATH, ForecastStore } from '../src/forecasts.ts';

describe.skipIf(!dbExists())('forecast API', () => {
  let app: FastifyInstance;
  let empty: FastifyInstance;
  beforeAll(async () => {
    const db = new Db(DB_PATH, true);
    app = await buildApp(db);
    empty = await buildApp(db, { forecasts: new ForecastStore('/nonexistent/forecasts.json') });
  });
  afterAll(async () => { await app.close(); await empty.close(); });

  it('explains how to generate forecasts when none exist', async () => {
    const r = await empty.inject('/api/forecast/summary');
    expect(r.statusCode).toBe(404);
    expect(r.json().detail).toContain('npm run forecast');
  });

  it('rejects a missing or unknown segment', async () => {
    expect((await app.inject('/api/forecast/series')).statusCode).toBe(400);
    if (existsSync(FORECAST_PATH)) expect((await app.inject('/api/forecast/series?segment=nope')).statusCode).toBe(400);
  });

  describe.skipIf(!existsSync(FORECAST_PATH))('with backtest results', () => {
    it('scores every model on every fold of the all-markets segment', async () => {
      const s = (await app.inject('/api/forecast/summary')).json() as ForecastSummary;
      expect(s.models.length).toBeGreaterThanOrEqual(15);
      for (const m of s.models) {
        expect(Object.keys(s.scores.all[m.id].folds).sort()).toEqual(s.folds.map((f) => f.id).sort());
      }
      // The seasonal-naive baseline defines skill = 0.
      for (const f of s.folds) expect(s.scores.all.snaive.folds[f.id].skill).toBeCloseTo(0, 6);
    });

    it('serves actuals that reconcile with the database and full-horizon forecasts', async () => {
      const s = (await app.inject('/api/forecast/series?segment=all')).json() as ForecastSeries;
      expect(Math.round(s.actual.reduce((a, d) => a + d.u, 0))).toBe(6_993_209);
      const sum = (await app.inject('/api/forecast/summary')).json() as ForecastSummary;
      for (const path of Object.values(s.forecasts.sarimax)) expect(path.mean).toHaveLength(sum.horizon);
      expect(s.horizonMae.lgbm).toHaveLength(sum.horizon);
    });
  });
});
