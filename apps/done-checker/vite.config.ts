import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { DEFAULT_API_PORT, SCREENS_PORT } from './src/ports.ts';

// The web screens. In development, /api goes to the local server (src/server-node.ts).
export default defineConfig({
  root: fileURLToPath(new URL('./src/web/', import.meta.url)),
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('./dist/web/', import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    // The local server accepts pages from this port only, so it must not move to another one.
    port: SCREENS_PORT,
    strictPort: true,
    proxy: { '/api': { target: `http://127.0.0.1:${process.env['PORT'] ?? String(DEFAULT_API_PORT)}` } },
  },
});
