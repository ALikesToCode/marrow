// The local version's two ports. The local server's guard accepts requests addressed to these
// ports only, so the Vite config and the server read them from here.

/** The local API's port when PORT is not set. */
export const DEFAULT_API_PORT = 8787;

/** The Vite dev server's port for the screens. vite.config.ts sets strictPort, so it never moves. */
export const SCREENS_PORT = 5173;
