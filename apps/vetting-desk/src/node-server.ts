import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { SqliteAdapter } from '@marrow/server/sqlite';
import { createVettingApi } from './api';
import { localOnly } from './local-guard';
import { localPorts } from './ports';

/**
 * Local API for `pnpm dev`: the vetting desk on Node, stored in a SQLite file under data/
 * (gitignored), listening on 127.0.0.1 only. It answers only requests addressed to this machine
 * on the API's port or the screens' port (src/local-guard.ts). Demo reset is on. Vite proxies
 * /api here.
 */
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = resolve(process.env['VETTING_DESK_DB'] ?? resolve(appDir, 'data', 'vetting-desk.sqlite'));
const ports = localPorts(process.env);

mkdirSync(dirname(dbPath), { recursive: true });
const app = await createVettingApi(new SqliteAdapter(dbPath), { demo: true });

serve({ fetch: localOnly(app, [ports.api, ports.web]).fetch, hostname: '127.0.0.1', port: ports.api }, (info) => {
  console.log(`Vetting desk API on http://127.0.0.1:${info.port}/api (database ${dbPath})`);
});
