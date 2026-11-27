import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { SqliteAdapter } from '@marrow/server/sqlite';
import { createVettingApi } from './api';
import { localOnly } from './local-guard';
import { localPorts } from './ports';
import { readDemoMode } from './server-config';

/**
 * Local API for `pnpm dev`: the vetting desk on Node, stored in a SQLite file under data/
 * (gitignored), listening on 127.0.0.1 only. It answers only requests addressed to this machine
 * on the API's port or the screens' port (src/local-guard.ts). Demo reset is off unless asked for
 * (src/server-config.ts). Vite proxies /api here.
 */
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = resolve(process.env['VETTING_DESK_DB'] ?? resolve(appDir, 'data', 'vetting-desk.sqlite'));
const ports = localPorts(process.env);
const demo = readDemoMode(process.argv.slice(2), process.env);

mkdirSync(dirname(dbPath), { recursive: true });
const app = await createVettingApi(new SqliteAdapter(dbPath), { demo });

serve({ fetch: localOnly(app, [ports.api, ports.web]).fetch, hostname: '127.0.0.1', port: ports.api }, (info) => {
  console.log(`Vetting desk API on http://127.0.0.1:${info.port}/api (database ${dbPath})`);
  console.log(
    demo
      ? 'Demo mode is on: an officer can reset the demo, which removes every job and puts the sample jobs back.'
      : 'Demo mode is off, so there is no reset. Use `pnpm --filter @marrow/vetting-desk dev:demo`, or set VETTING_DESK_DEMO=on.',
  );
});
