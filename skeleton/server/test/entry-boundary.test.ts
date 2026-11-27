import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

/** Every source file reachable from `entry` through relative imports, with its import specifiers. */
function importGraph(entry: string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const pending = [resolve(SRC, entry)];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (graph.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    const specifiers = [...text.matchAll(/(?:import|export)[^'";]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
      (match) => match[1] ?? match[2] ?? '',
    );
    graph.set(file, specifiers);
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) pending.push(join(dirname(file), `${specifier}.ts`));
    }
  }
  return graph;
}

describe('package boundaries', () => {
  it('keeps node:sqlite, the SQL adapters and Node-only globals out of the main entry, so it runs on Workers', () => {
    const graph = importGraph('index.ts');
    const files = [...graph.keys()].map((file) => file.slice(SRC.length + 1));
    expect(files).toContain('factory.ts');
    expect(files).toContain('adapters/memory.ts');
    expect(files).not.toContain('adapters/sqlite.ts');
    expect(files).not.toContain('adapters/d1.ts');
    for (const [file, specifiers] of graph) {
      for (const specifier of specifiers) {
        expect(specifier, file).not.toMatch(/^node:/);
        expect(['@marrow/core', 'hono', 'hono/utils/http-status'].includes(specifier) || specifier.startsWith('.'), `${file}: ${specifier}`).toBe(true);
      }
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/\b(process|Buffer|require|__dirname)\b/);
    }
  });

  it('keeps Node out of the D1 adapter as well', () => {
    for (const [file, specifiers] of importGraph('adapters/d1.ts')) {
      expect(file).not.toMatch(/sqlite\.ts$/);
      for (const specifier of specifiers) expect(specifier, file).not.toMatch(/^node:/);
    }
  });

  it('never imports an app', () => {
    for (const entry of ['index.ts', 'adapters/sqlite.ts', 'adapters/d1.ts']) {
      for (const specifiers of importGraph(entry).values()) {
        for (const specifier of specifiers) expect(specifier).not.toMatch(/vetting-desk|done-checker|apps\//);
      }
    }
  });
});
