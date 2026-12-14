import duckdb from 'duckdb';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.ATLAS_DB ?? resolve(here, '../data/atlas.duckdb');
export const DATASET_DIR =
  process.env.DATASET_DIR ??
  join(homedir(), '.cache/kagglehub/datasets/kuldeepjangra/ultimate-global-gta-6-preorder-analytics-dataset/versions/1');

export type Row = Record<string, unknown>;

/** Thin promise wrapper over the callback-style duckdb driver. */
export class Db {
  private db: duckdb.Database;
  private conn: duckdb.Connection;
  constructor(path: string, readOnly: boolean) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new duckdb.Database(path, readOnly ? { access_mode: 'READ_ONLY' } : {});
    this.conn = this.db.connect();
  }
  close(): Promise<void> {
    return new Promise((ok, fail) => this.db.close((err) => (err ? fail(err) : ok())));
  }
  all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new Promise((ok, fail) =>
      this.conn.all(sql, ...params, (err: Error | null, rows: duckdb.TableData) => (err ? fail(err) : ok(normalize(rows) as T[]))),
    );
  }
  exec(sql: string): Promise<void> {
    return new Promise((ok, fail) => this.conn.exec(sql, (err) => (err ? fail(err) : ok())));
  }
}

/** DuckDB returns BIGINT as JS bigint and DATE as Date; convert both to JSON-friendly values. */
function normalize(rows: duckdb.TableData): Row[] {
  return rows.map((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'bigint') out[k] = Number(v);
      else if (v instanceof Date) out[k] = v.toISOString().slice(0, 10);
      else out[k] = v;
    }
    return out;
  });
}

export const dbExists = () => existsSync(DB_PATH);
