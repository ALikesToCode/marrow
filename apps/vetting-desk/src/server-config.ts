/**
 * What the local server reads from its command line and environment, apart from
 * src/node-server.ts, which starts the server when imported, so that it can be tested.
 */

const ON = new Set(['on', '1', 'true']);
const OFF = new Set(['', 'off', '0', 'false']);

/**
 * Whether the local server runs in demo mode, which turns on POST /api/reset. A reset removes every
 * job, jobs an officer created included, and puts the sample jobs back, so demo mode is off unless
 * asked for: `--demo`, or VETTING_DESK_DEMO set to on (or 1, true). A value that is neither on nor
 * off stops the server, so a typing mistake cannot leave reset on.
 */
export function readDemoMode(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): boolean {
  const value = (env['VETTING_DESK_DEMO'] ?? '').trim().toLowerCase();
  if (!ON.has(value) && !OFF.has(value)) {
    throw new Error(`VETTING_DESK_DEMO is "${env['VETTING_DESK_DEMO'] ?? ''}". Set it to on or off, or leave it unset (off).`);
  }
  return argv.includes('--demo') || ON.has(value);
}
