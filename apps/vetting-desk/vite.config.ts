import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where `pnpm dev` runs the Node API (src/node-server.ts). */
const apiPort = Number(process.env['VETTING_DESK_API_PORT'] ?? 8741);

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env['VETTING_DESK_WEB_PORT'] ?? 5741),
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
  // The web build is what the Worker serves as static assets (wrangler.jsonc).
  build: { outDir: 'dist', emptyOutDir: true },
});
