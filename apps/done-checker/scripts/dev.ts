// Starts the local API server and the Vite dev server together, and stops both when either stops
// or on Ctrl-C.
//
//   pnpm --filter @marrow/done-checker dev
//
// The API listens on http://127.0.0.1:8787 (PORT to change it), the screens on
// http://127.0.0.1:5173, which forwards /api to the API. Arguments go to the server, so
// `pnpm --filter @marrow/done-checker dev --demo` turns on demo mode (the reset route).

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('..', import.meta.url));
const bin = (name: string) => fileURLToPath(new URL(`../node_modules/.bin/${name}`, import.meta.url));

const children: ChildProcess[] = [
  spawn(bin('tsx'), ['watch', '--clear-screen=false', 'src/server-node.ts', ...process.argv.slice(2)], { cwd: appDir, stdio: 'inherit' }),
  spawn(bin('vite'), [], { cwd: appDir, stdio: 'inherit' }),
];

let stopping = false;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
}

for (const child of children) child.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
