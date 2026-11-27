/**
 * The local version's two ports: the Node API and the Vite dev server for the screens. The API's
 * guard (src/local-guard.ts) answers only requests addressed to these ports, so the API and
 * vite.config.ts both read them from here.
 */

export const DEFAULT_API_PORT = 8741;
export const DEFAULT_WEB_PORT = 5741;

export interface LocalPorts {
  api: number;
  web: number;
}

/** VETTING_DESK_API_PORT and VETTING_DESK_WEB_PORT, or the defaults. A value that is not a port stops the server. */
export function localPorts(env: Readonly<Record<string, string | undefined>>): LocalPorts {
  return {
    api: readPort(env, 'VETTING_DESK_API_PORT', DEFAULT_API_PORT),
    web: readPort(env, 'VETTING_DESK_WEB_PORT', DEFAULT_WEB_PORT),
  };
}

function readPort(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number): number {
  const value = (env[name] ?? '').trim();
  if (value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} is "${env[name] ?? ''}". Set it to a port number from 1 to 65535, or leave it unset.`);
  }
  return port;
}
