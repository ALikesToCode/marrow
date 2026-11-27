import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { MemoryAdapter } from '@marrow/server';
import { createVettingApi } from '../src/api';
import { isLocalAddress, localOnly } from '../src/local-guard';
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT, localPorts } from '../src/ports';

const PORTS = [DEFAULT_API_PORT, DEFAULT_WEB_PORT];
const OFFICER_HEADERS = { 'X-Acting-Identity': 'officer-1', 'X-Acting-Role': 'officer' };

describe('the local server guard', () => {
  it("accepts this machine on the app's own ports only", () => {
    for (const value of ['127.0.0.1:8741', 'localhost:5741', '[::1]:8741', 'http://127.0.0.1:5741', 'http://localhost:5741', 'http://[::1]:8741']) {
      expect([value, isLocalAddress(value, PORTS)]).toEqual([value, true]);
    }
    for (const value of [
      'localhost:3000',
      'http://localhost:3000',
      'http://127.0.0.1:8080',
      'localhost',
      'http://localhost',
      'https://localhost:5741',
      'example.org',
      'evil.example:8741',
      'http://127.0.0.1.example.org:8741',
      'http://user@localhost:5741',
      'http://localhost:5741/path',
      'null',
      'file://localhost',
      '',
    ]) {
      expect([value, isLocalAddress(value, PORTS)]).toEqual([value, false]);
    }
  });

  const app = localOnly(new Hono().post('/api/jobs', (c) => c.text('reached')), PORTS);

  it('lets requests from its own screens, through the Vite proxy, and from tools with no Origin through', async () => {
    const plain = await app.request('http://127.0.0.1:8741/api/jobs', { method: 'POST' });
    expect(await plain.text()).toBe('reached');
    const fromScreens = await app.request('http://127.0.0.1:8741/api/jobs', { method: 'POST', headers: { Origin: 'http://localhost:5741' } });
    expect(fromScreens.status).toBe(200);
    // The Vite proxy forwards the browser's Host, which names the screens' port.
    const proxied = await app.request('http://127.0.0.1:8741/api/jobs', {
      method: 'POST',
      headers: { Host: '127.0.0.1:5741', Origin: 'http://127.0.0.1:5741' },
    });
    expect(proxied.status).toBe(200);
  });

  it('refuses another web site, a page served by another local server, and a rebound host name', async () => {
    const crossSite = await app.request('http://127.0.0.1:8741/api/jobs', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(crossSite.status).toBe(403);
    const otherLocalServer = await app.request('http://127.0.0.1:8741/api/jobs', { method: 'POST', headers: { Origin: 'http://localhost:3000' } });
    expect(otherLocalServer.status).toBe(403);
    const otherPort = await app.request('http://127.0.0.1:3000/api/jobs', { method: 'POST', headers: { Host: '127.0.0.1:3000' } });
    expect(otherPort.status).toBe(403);
    const rebound = await app.request('http://evil.example:8741/api/jobs', { method: 'POST', headers: { Host: 'evil.example:8741' } });
    expect(rebound.status).toBe(403);
    expect((await rebound.json()).error.code).toBe('NOT_LOCAL');
  });

  it('guards reads and writes of the real API alike, the demo reset included', async () => {
    const api = localOnly(await createVettingApi(new MemoryAdapter(), { demo: true }), PORTS);
    const rebound = await api.request('http://evil.example:8741/api/jobs', { headers: { Host: 'evil.example:8741' } });
    expect(rebound.status).toBe(403);
    const crossSiteReset = await api.request('http://127.0.0.1:8741/api/reset', {
      method: 'POST',
      headers: { ...OFFICER_HEADERS, Origin: 'https://evil.example' },
    });
    expect(crossSiteReset.status).toBe(403);
    const localReset = await api.request('http://127.0.0.1:8741/api/reset', {
      method: 'POST',
      headers: { ...OFFICER_HEADERS, Origin: 'http://127.0.0.1:5741' },
    });
    expect(localReset.status).toBe(200);
  });
});

describe('the local ports', () => {
  it('reads VETTING_DESK_API_PORT and VETTING_DESK_WEB_PORT, and refuses a value that is not a port', () => {
    expect(localPorts({})).toEqual({ api: 8741, web: 5741 });
    expect(localPorts({ VETTING_DESK_API_PORT: '9001', VETTING_DESK_WEB_PORT: ' 9002 ' })).toEqual({ api: 9001, web: 9002 });
    for (const value of ['abc', '0', '70000', '87.5']) {
      expect(() => localPorts({ VETTING_DESK_API_PORT: value })).toThrow(/Set it to a port number/);
    }
  });
});
