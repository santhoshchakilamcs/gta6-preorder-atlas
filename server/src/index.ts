import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { DB_PATH, Db, dbExists } from './db.ts';
import { ingest } from './ingest.ts';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8787);
const prod = process.env.NODE_ENV === 'production';

if (!dbExists()) {
  console.log(`No database at ${DB_PATH}; building it from the raw CSVs first.`);
  await ingest();
}

const db = new Db(DB_PATH, true);
const app = await buildApp(db, { logger: true, staticDir: prod ? resolve(here, '../../client/dist') : undefined });
await app.listen({ port, host: '127.0.0.1' });
if (prod) console.log(`GTA VI Preorder Atlas on http://localhost:${port}`);
