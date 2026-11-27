import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { isAllowedAddress, localOnly } from '../src/local-guard.ts';

const PORTS = [8787, 5173];

describe('the local server guard', () => {
  it("accepts this machine on the app's own ports only", () => {
    for (const value of ['127.0.0.1:8787', 'localhost:5173', '[::1]:8787', 'http://127.0.0.1:5173', 'http://localhost:5173', 'http://[::1]:8787']) {
      expect([value, isAllowedAddress(value, PORTS)]).toEqual([value, true]);
    }
    for (const value of [
      'localhost:3000',
      'http://localhost:3000',
      'http://127.0.0.1:8080',
      'localhost',
      'http://localhost',
      'https://localhost:5173',
      'example.org',
      'evil.example:8787',
      'http://127.0.0.1.example.org:8787',
      'http://user@localhost:5173',
      'null',
      'file://localhost',
      '',
    ]) {
      expect([value, isAllowedAddress(value, PORTS)]).toEqual([value, false]);
    }
  });

  const app = localOnly(new Hono().post('/api/jobs', (c) => c.text('reached')), { ports: PORTS });

  it('lets requests from its own screens and from tools with no Origin through', async () => {
    const plain = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST' });
    expect(await plain.text()).toBe('reached');
    const fromScreens = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST', headers: { Origin: 'http://localhost:5173' } });
    expect(fromScreens.status).toBe(200);
    // The Vite proxy forwards the browser's Host, which names the screens' port.
    const proxied = await app.request('http://127.0.0.1:8787/api/jobs', {
      method: 'POST',
      headers: { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173' },
    });
    expect(proxied.status).toBe(200);
  });

  it('refuses another web site, a page served by another local server, and a rebound host name', async () => {
    const crossSite = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(crossSite.status).toBe(403);
    const otherLocalServer = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST', headers: { Origin: 'http://localhost:3000' } });
    expect(otherLocalServer.status).toBe(403);
    const otherPort = await app.request('http://127.0.0.1:3000/api/jobs', { method: 'POST', headers: { Host: '127.0.0.1:3000' } });
    expect(otherPort.status).toBe(403);
    const rebound = await app.request('http://evil.example:8787/api/jobs', { method: 'POST', headers: { Host: 'evil.example:8787' } });
    expect(rebound.status).toBe(403);
  });
});
