import { describe, expect, it } from 'vitest';
import { readDemoMode } from '../src/server-config';

describe('the local server configuration', () => {
  it('leaves demo mode, and so the reset route, off unless asked for', () => {
    expect(readDemoMode([], {})).toBe(false);
    for (const value of ['off', 'OFF', '0', 'false', '']) expect(readDemoMode([], { VETTING_DESK_DEMO: value })).toBe(false);
  });

  it('turns demo mode on with --demo or VETTING_DESK_DEMO=on', () => {
    expect(readDemoMode(['--demo'], {})).toBe(true);
    for (const value of ['on', 'ON', '1', 'true', ' on ']) expect(readDemoMode([], { VETTING_DESK_DEMO: value })).toBe(true);
  });

  it('refuses a value that is neither on nor off, so a typing mistake cannot leave reset on', () => {
    expect(() => readDemoMode([], { VETTING_DESK_DEMO: 'yes please' })).toThrow(/Set it to on or off/);
  });
});
