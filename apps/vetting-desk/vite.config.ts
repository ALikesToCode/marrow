import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { localPorts } from './src/ports';

/** Where `pnpm dev` runs the Node API (src/node-server.ts) and these screens. */
const ports = localPorts(process.env);

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: ports.web,
    // The API's local guard accepts pages from this port only, so it must not move to another one.
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${ports.api}` },
  },
  // The web build is what the Worker serves as static assets (wrangler.jsonc).
  build: { outDir: 'dist', emptyOutDir: true },
});
