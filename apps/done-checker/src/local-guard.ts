import { Hono } from 'hono';

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** True for a Host header or Origin URL that names this machine, on any port. */
export function isLocalAddress(value: string): boolean {
  try {
    const url = new URL(value.includes('://') ? value : `http://${value}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOCAL_HOSTNAMES.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Wraps an app so it answers only requests addressed to this machine. A Host check stops DNS
 * rebinding; an Origin check stops other web sites from posting to the server from a browser.
 */
export function localOnly(app: Hono): Hono {
  const guarded = new Hono();
  guarded.use('*', async (c, next) => {
    // On Node the URL's host is the Host header; a request built in-process may have only the URL.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    const origin = c.req.header('origin');
    if (!isLocalAddress(host) || (origin !== undefined && !isLocalAddress(origin))) {
      return c.json(
        { error: { code: 'ROLE_NOT_PERMITTED', message: 'The local done-checker answers only requests from this machine.' } },
        403,
      );
    }
    return next();
  });
  guarded.route('/', app);
  return guarded;
}
