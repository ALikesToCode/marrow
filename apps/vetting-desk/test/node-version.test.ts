import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The Node version the repository needs: 22.18, the first 22.x that runs TypeScript files without a
 * flag, which the done-checker's CLI bins rely on. `node:sqlite`, which this app's local API uses,
 * loads without a flag from 22.13.
 */
const NEEDED = [22, 18] as const;

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function minimumOf(range: string): number[] {
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
  if (match === null) throw new Error(`engines.node is not a plain minimum: ${range}`);
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

describe('the Node version', () => {
  it('engines in the root package.json asks for the version the code needs, no lower', () => {
    const engines = (JSON.parse(read('../../../package.json')) as { engines: { node: string } }).engines.node;
    const [major = 0, minor = 0] = minimumOf(engines);
    expect([major, minor]).toEqual([...NEEDED]);
  });

  it.each([
    ['the root README', '../../../README.md'],
    ["this app's README", '../README.md'],
  ])('%s names the same minimum and no lower one', (_name, path) => {
    const text = read(path);
    const named = [...text.matchAll(/Node(?:\.js)? (\d+)\.(\d+) or later/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(named.length).toBeGreaterThan(0);
    for (const version of named) expect(version).toEqual([...NEEDED]);
  });
});
