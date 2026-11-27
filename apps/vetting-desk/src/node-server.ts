import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { SqliteAdapter } from '@marrow/server/sqlite';
import { createVettingApi } from './api';

/**
 * Local API for `pnpm dev`: the vetting desk on Node, stored in a SQLite file under data/
 * (gitignored), listening on 127.0.0.1 only. Demo reset is on. Vite proxies /api here.
 */
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = resolve(process.env['VETTING_DESK_DB'] ?? resolve(appDir, 'data', 'vetting-desk.sqlite'));
const port = Number(process.env['VETTING_DESK_API_PORT'] ?? 8741);

mkdirSync(dirname(dbPath), { recursive: true });
const app = await createVettingApi(new SqliteAdapter(dbPath), { demo: true });

serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
  console.log(`Vetting desk API on http://127.0.0.1:${info.port}/api (database ${dbPath})`);
});
