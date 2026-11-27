import { describe, expect, it } from 'vitest';
import { makeHeaderIdentityProvider, makeStaticIdentityProvider } from '../src/identity';
import { newId, nowIso } from '../src/ids';

function requestWith(headers: Record<string, string>) {
  const h = new Headers(headers);
  return { header: (name: string) => h.get(name) ?? undefined };
}

describe('makeHeaderIdentityProvider', () => {
  it('reads the identity and role from the X-Acting-Identity and X-Acting-Role headers', () => {
    const provider = makeHeaderIdentityProvider('nobody', 'none');
    expect(provider(requestWith({ 'x-acting-identity': 'officer-a', 'X-Acting-Role': 'reviewer' }))).toEqual({
      identity: 'officer-a',
      role: 'reviewer',
    });
  });

  it('falls back to the defaults when the headers are absent', () => {
    expect(makeHeaderIdentityProvider('guest', 'viewer')(requestWith({}))).toEqual({
      identity: 'guest',
      role: 'viewer',
    });
    expect(makeHeaderIdentityProvider()(requestWith({}))).toEqual({ identity: '', role: '' });
  });

  it('treats a blank header, which the client sends when no one is chosen, as absent', () => {
    expect(makeHeaderIdentityProvider('guest', 'viewer')(requestWith({ 'X-Acting-Identity': '', 'X-Acting-Role': ' ' }))).toEqual({
      identity: 'guest',
      role: 'viewer',
    });
  });

  it('re-exports the static provider from core', () => {
    expect(makeStaticIdentityProvider('tester', 'reviewer')(requestWith({}))).toEqual({
      identity: 'tester',
      role: 'reviewer',
    });
  });
});

describe('ids', () => {
  it('produces distinct ids and ISO 8601 UTC timestamps', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
