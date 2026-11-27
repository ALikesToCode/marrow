import { Hono } from 'hono';

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * True for a Host header or an Origin URL that names this machine on one of `ports`. An Origin must
 * be plain http, since the local screens and API are served over http. A missing port means 80.
 */
export function isAllowedAddress(value: string, ports: readonly number[]): boolean {
  const isUrl = value.includes('://');
  try {
    const url = new URL(isUrl ? value : `http://${value}`);
    if (url.protocol !== 'http:' || !LOCAL_HOSTNAMES.has(url.hostname)) return false;
    if (url.username !== '' || url.password !== '' || (isUrl && url.pathname !== '/' && url.pathname !== '')) return false;
    const port = url.port === '' ? 80 : Number(url.port);
    return ports.includes(port);
  } catch {
    return false;
  }
}

export interface LocalOnlyOptions {
  /** The ports this app is reached on: the API's own port and the Vite dev server's port. */
  ports: readonly number[];
}

/**
 * Wraps an app so it answers only requests addressed to this machine, on the app's own ports. The
 * Host check stops DNS rebinding. The Origin check stops other web sites, including other local
 * servers on other ports, from posting to the server from a browser. A request with no Origin, such
 * as one from the CLI or the MCP server, passes when its Host is allowed.
 */
export function localOnly(app: Hono, options: LocalOnlyOptions): Hono {
  const ports = [...options.ports];
  const guarded = new Hono();
  guarded.use('*', async (c, next) => {
    // On Node the URL's host is the Host header; a request built in-process may have only the URL.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    const origin = c.req.header('origin');
    if (!isAllowedAddress(host, ports) || (origin !== undefined && !isAllowedAddress(origin, ports))) {
      return c.json(
        {
          error: {
            code: 'ROLE_NOT_PERMITTED',
            message: `The local done-checker answers only requests from its own pages on this machine (ports ${ports.join(' and ')}).`,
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
