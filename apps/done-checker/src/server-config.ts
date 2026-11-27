// What the local server reads from its command line and environment, kept apart from
// server-node.ts (which starts the server when imported) so it can be tested.

import { DEFAULT_API_PORT } from './ports.ts';

export interface ServerConfig {
  port: number;
  /** Demo mode registers POST /api/reset, which removes every task and puts the sample tasks back. */
  demo: boolean;
}

const ON = new Set(['on', '1', 'true']);
const OFF = new Set(['', 'off', '0', 'false']);

/**
 * Demo mode is off unless `--demo` is passed or DONE_CHECKER_DEMO is `on` (or `1`, `true`). A value
 * that is neither on nor off stops the server, so a typing mistake cannot leave reset turned on.
 */
export function readServerConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): ServerConfig {
  const port = Number.parseInt(env['PORT'] ?? '', 10) || DEFAULT_API_PORT;
  const value = (env['DONE_CHECKER_DEMO'] ?? '').trim().toLowerCase();
  if (!ON.has(value) && !OFF.has(value)) {
    throw new Error(`DONE_CHECKER_DEMO is "${env['DONE_CHECKER_DEMO'] ?? ''}". Set it to on or off, or leave it unset (off).`);
  }
  return { port, demo: argv.includes('--demo') || ON.has(value) };
}
