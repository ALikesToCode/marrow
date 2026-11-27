import { describe, expect, it } from 'vitest';
import { readServerConfig } from '../src/server-config.ts';

describe('the local server configuration', () => {
  it('leaves demo mode (the reset route) off unless asked for', () => {
    expect(readServerConfig([], {})).toEqual({ port: 8787, demo: false });
    for (const value of ['off', '0', 'false', '']) expect(readServerConfig([], { DONE_CHECKER_DEMO: value }).demo).toBe(false);
  });

  it('turns demo mode on with --demo or DONE_CHECKER_DEMO=on', () => {
    expect(readServerConfig(['--demo'], {}).demo).toBe(true);
    for (const value of ['on', 'ON', '1', 'true']) expect(readServerConfig([], { DONE_CHECKER_DEMO: value }).demo).toBe(true);
  });

  it('refuses a value that is neither on nor off, and reads PORT', () => {
    expect(() => readServerConfig([], { DONE_CHECKER_DEMO: 'yes please' })).toThrow(/Set it to on or off/);
    expect(readServerConfig([], { PORT: '9001' }).port).toBe(9001);
  });
});
