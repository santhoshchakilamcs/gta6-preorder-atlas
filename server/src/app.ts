import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { ZodError } from 'zod';
import type { Filters, MetaResponse } from '@atlas/shared';
import type { Db } from './db.ts';
import { cacheKey, parseFilters } from './filters.ts';
import * as q from './queries.ts';
import { ForecastStore } from './forecasts.ts';

/** Small LRU: the data is static, so a result for a given filter set never goes stale. */
class Lru<V> {
  private map = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }
  set(k: string, v: V) {
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

type Handler = (db: Db, f: Filters) => Promise<unknown>;
const ROUTES: Record<string, Handler> = {
  overview: q.getOverview,
  markets: q.getMarkets,
  platforms: q.getPlatforms,
  editions: q.getEditions,
  retail: q.getRetail,
  marketing: q.getMarketing,
  timing: q.getTiming,
  pricing: q.getPricing,
};

export async function buildApp(db: Db, opts: { staticDir?: string; logger?: boolean; forecasts?: ForecastStore } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, querystringParser: (s) => Object.fromEntries(groupParams(new URLSearchParams(s))) });
  const meta: MetaResponse = await q.getMeta(db);
  const cache = new Lru<unknown>(500);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: 'Invalid filters', detail: err.issues });
    app.log.error(err);
    return reply.status(500).send({ error: 'Query failed' });
  });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/meta', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=3600');
    return meta;
  });

  for (const [name, handler] of Object.entries(ROUTES)) {
    app.get(`/api/${name}`, async (req, reply) => {
      const f = parseFilters(req.query, meta);
      const key = cacheKey(name, f);
      let body = cache.get(key);
      reply.header('x-cache', body ? 'hit' : 'miss');
      if (!body) {
        const t0 = performance.now();
        body = await handler(db, f);
        cache.set(key, body);
        reply.header('server-timing', `db;dur=${(performance.now() - t0).toFixed(1)}`);
      }
      return body;
    });
  }

  const fc = opts.forecasts ?? new ForecastStore();
  const missing = { error: 'No forecasts yet', detail: 'Run `npm run forecast` to backtest the models.' };
  app.get('/api/forecast/summary', async (_req, reply) => {
    const s = fc.getSummary();
    if (!s) return reply.status(404).send(missing);
    reply.header('etag', `"${fc.version()}"`);
    return s;
  });
  app.get('/api/forecast/series', async (req, reply) => {
    const segment = (req.query as Record<string, unknown>).segment;
    if (typeof segment !== 'string' || !segment) return reply.status(400).send({ error: 'segment is required' });
    const s = fc.getSeries(segment);
    if (s === null) return reply.status(404).send(missing);
    if (s === undefined) return reply.status(400).send({ error: `Unknown segment: ${segment}` });
    return s;
  });

  if (opts.staticDir && existsSync(opts.staticDir)) {
    await app.register(fastifyStatic, { root: opts.staticDir });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/') ? reply.status(404).send({ error: 'Not found' }) : reply.sendFile('index.html'));
  }
  return app;
}

/** Turn repeated keys into arrays (platform=A&platform=B → { platform: ['A','B'] }). */
function groupParams(p: URLSearchParams): Map<string, string | string[]> {
  const out = new Map<string, string | string[]>();
  for (const [k, v] of p) {
    const prev = out.get(k);
    out.set(k, prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]);
  }
  return out;
}
