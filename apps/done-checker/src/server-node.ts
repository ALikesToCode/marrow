// The local done-checker server: the API on Node, with SQLite storage and the local executor.
//
// It runs the commands written in its task specs on this machine, so it listens on 127.0.0.1 only
// and refuses requests whose Host or Origin is not this machine on the API's port or the screens'
// port. Never expose it to a network.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { SqliteAdapter } from '@marrow/server/sqlite';
import { createDoneCheckerApi } from './api.ts';
import { localOnly } from './local-guard.ts';
import { LocalExecutor } from './local-executor.ts';
import { DEFAULT_API_PORT, SCREENS_PORT } from './ports.ts';
import { buildSampleRepos } from './sample-repos.ts';

export const HOST = '127.0.0.1';

async function main(): Promise<void> {
  const dataDir = fileURLToPath(new URL('../.data/', import.meta.url));
  const sampleRepoRoot = `${dataDir}sample-repos`;
  const port = Number.parseInt(process.env['PORT'] ?? '', 10) || DEFAULT_API_PORT;
  const demo = process.env['DONE_CHECKER_DEMO'] !== 'off';

  await mkdir(dataDir, { recursive: true });
  await buildSampleRepos(sampleRepoRoot, { onlyIfMissing: true });

  const api = await createDoneCheckerApi({
    storage: new SqliteAdapter(`${dataDir}done-checker.db`),
    executor: new LocalExecutor(),
    mode: 'local',
    sampleRepoRoot,
    demo,
    // A reset puts the sample repositories back too, undoing any fix made in them.
    beforeReset: async () => {
      await buildSampleRepos(sampleRepoRoot);
    },
  });

  // Only the API's own port and the screens' port: a page served by any other local server is refused.
  serve({ fetch: localOnly(api, { ports: [port, SCREENS_PORT] }).fetch, hostname: HOST, port }, (info) => {
    console.log(`Done-checker API on http://${HOST}:${info.port}/api (local version: it runs the commands in its tasks).`);
    console.log(`Sample repositories: ${sampleRepoRoot}`);
    if (demo) console.log('Demo reset is on. Set DONE_CHECKER_DEMO=off to turn it off.');
  });
}

await main();
