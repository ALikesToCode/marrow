import { Hono } from 'hono';

/** The names of this machine a local page or tool may use. */
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * True for a Host header ("127.0.0.1:8741") or an Origin URL ("http://localhost:5741") that names
 * this machine on one of `ports`. An Origin must be plain http with no path or user, since the local
 * screens and API are served over http. A missing port means 80.
 */
export function isLocalAddress(value: string, ports: readonly number[]): boolean {
  const isUrl = value.includes('://');
  try {
    const url = new URL(isUrl ? value : `http://${value}`);
    if (url.protocol !== 'http:' || !LOCAL_HOSTNAMES.has(url.hostname)) return false;
    if (url.username !== '' || url.password !== '') return false;
    if (isUrl && url.pathname !== '/' && url.pathname !== '') return false;
    return ports.includes(url.port === '' ? 80 : Number(url.port));
  } catch {
    return false;
  }
}

/**
 * Wraps the local API so it answers only requests addressed to this machine on the app's own
 * ports. The Host check stops DNS rebinding: a page on another site whose name has been pointed at
 * 127.0.0.1 still sends its own name as the Host. The Origin check, when a browser sends one,
 * stops pages on other sites, and pages served by other local servers on other ports. A request
 * with no Origin, such as one from curl, passes when its Host is allowed.
 */
export function localOnly(app: Hono, ports: readonly number[]): Hono {
  const allowed = [...ports];
  const guarded = new Hono();
  guarded.use('*', async (c, next) => {
    // On Node the URL's host is the Host header; a request built in-process may have only the URL.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    const origin = c.req.header('origin');
    if (!isLocalAddress(host, allowed) || (origin !== undefined && !isLocalAddress(origin, allowed))) {
      return c.json(
        {
          error: {
            code: 'NOT_LOCAL',
            message: `The local vetting desk answers only its own pages and tools on this machine, at 127.0.0.1 or localhost on port ${allowed.join(' or ')}.`,
          },
        },
        403,
      );
    }
    return next();
  });
  guarded.route('/', app);
  return guarded;
}
