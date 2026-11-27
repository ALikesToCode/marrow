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
import { SCREENS_PORT } from './ports.ts';
import { buildSampleRepos } from './sample-repos.ts';
import { readServerConfig } from './server-config.ts';

export const HOST = '127.0.0.1';

async function main(): Promise<void> {
  const dataDir = fileURLToPath(new URL('../.data/', import.meta.url));
  const sampleRepoRoot = `${dataDir}sample-repos`;
  // Demo mode (reset) is off unless asked for: a reset removes the tasks the developer wrote.
  const { port, demo } = readServerConfig(process.argv.slice(2), process.env);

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
    console.log(
      demo
        ? 'Demo mode is on: a developer can reset the sample tasks, which removes every other task.'
        : 'Demo mode is off, so there is no reset. Pass --demo or set DONE_CHECKER_DEMO=on to turn it on.',
    );
  });
}

await main();
