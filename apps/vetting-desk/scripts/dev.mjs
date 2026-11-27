// `pnpm --filter @marrow/vetting-desk dev`: starts the Node API (src/node-server.ts, restarted on
// change) and the Vite dev server, which proxies /api to it. Both listen on 127.0.0.1 only.
// `--demo` (the dev:demo script) is passed to the API and turns on demo reset.
// Ctrl+C stops both; if either stops on its own, the other is stopped too.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = (name) => join(appDir, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name);

const apiArgs = process.argv.slice(2).filter((arg) => arg === '--demo');

const children = [
  spawn(bin('tsx'), ['watch', '--clear-screen=false', 'src/node-server.ts', ...apiArgs], { cwd: appDir, stdio: 'inherit' }),
  spawn(bin('vite'), [], { cwd: appDir, stdio: 'inherit' }),
];

let stopping = false;
function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
}

for (const child of children) {
  child.on('exit', (code) => stopAll(code ?? 1));
  child.on('error', (error) => {
    console.error(error.message);
    stopAll(1);
  });
}
process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
