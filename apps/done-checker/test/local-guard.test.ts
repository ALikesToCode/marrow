import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { isLocalAddress, localOnly } from '../src/local-guard.ts';

describe('the local server guard', () => {
  it('knows which addresses are this machine', () => {
    for (const value of ['127.0.0.1:8787', 'localhost:5173', 'localhost', '[::1]:8787', 'http://127.0.0.1:5173', 'http://localhost:5173']) {
      expect(isLocalAddress(value)).toBe(true);
    }
    for (const value of ['example.org', 'evil.example:8787', 'http://127.0.0.1.example.org', 'null', 'file://localhost', '']) {
      expect(isLocalAddress(value)).toBe(false);
    }
  });

  const app = localOnly(new Hono().post('/api/jobs', (c) => c.text('reached')));

  it('lets requests from this machine through', async () => {
    const plain = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST' });
    expect(await plain.text()).toBe('reached');
    const fromScreens = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST', headers: { Origin: 'http://localhost:5173' } });
    expect(fromScreens.status).toBe(200);
  });

  it('refuses another web site posting from a browser, and a rebound host name', async () => {
    const crossSite = await app.request('http://127.0.0.1:8787/api/jobs', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(crossSite.status).toBe(403);
    const rebound = await app.request('http://evil.example:8787/api/jobs', { method: 'POST', headers: { Host: 'evil.example:8787' } });
    expect(rebound.status).toBe(403);
  });
});
