import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForecastSeries, ForecastSummary } from '@atlas/shared';

const here = dirname(fileURLToPath(import.meta.url));
export const FORECAST_PATH = process.env.ATLAS_FORECASTS ?? resolve(here, '../data/forecasts.json');

interface Raw extends Omit<ForecastSummary, 'scores'> {
  results: Record<string, {
    actual: ForecastSeries['actual'];
    forecasts: ForecastSeries['forecasts'];
    metrics: Record<string, { folds: ForecastSummary['scores'][string][string]['folds']; fitSeconds: number; horizonMae: number[] }>;
    importance: ForecastSeries['importance'];
  }>;
}

/** Reads the Python backtest output, reloading when the file changes so a re-run shows up without a restart. */
export class ForecastStore {
  private mtime = 0;
  private raw: Raw | null = null;
  private summary: ForecastSummary | null = null;

  constructor(private path = FORECAST_PATH) {}

  private load(): Raw | null {
    if (!existsSync(this.path)) return (this.raw = null);
    const m = statSync(this.path).mtimeMs;
    if (m !== this.mtime) {
      this.raw = JSON.parse(readFileSync(this.path, 'utf8')) as Raw;
      this.mtime = m;
      this.summary = null;
    }
    return this.raw;
  }

  version(): string { this.load(); return String(this.mtime); }

  getSummary(): ForecastSummary | null {
    const r = this.load();
    if (!r) return null;
    if (!this.summary) {
      const scores: ForecastSummary['scores'] = {};
      for (const [sid, res] of Object.entries(r.results)) {
        scores[sid] = Object.fromEntries(Object.entries(res.metrics).map(([mid, m]) => [mid, { folds: m.folds, fitSeconds: m.fitSeconds }]));
      }
      const { results: _omit, ...rest } = r;
      this.summary = { ...rest, scores };
    }
    return this.summary;
  }

  getSeries(segment: string): ForecastSeries | null | undefined {
    const r = this.load();
    if (!r) return null;
    const res = r.results[segment];
    if (!res) return undefined;
    return {
      segment,
      actual: res.actual,
      forecasts: res.forecasts,
      horizonMae: Object.fromEntries(Object.entries(res.metrics).map(([mid, m]) => [mid, m.horizonMae])),
      importance: res.importance,
    };
  }
}
