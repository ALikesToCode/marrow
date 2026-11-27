import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SAMPLE_TASKS, sampleRepository } from './app.ts';

const run = promisify(execFile);

export const SAMPLE_DIR = fileURLToPath(new URL('../sample/', import.meta.url));

/**
 * Builds one throwaway git repository per sample task under `root`: the sample project as the base
 * commit, tagged `base`, then the agent's change from `sample/changes/<task>/` as a second commit.
 * Author, dates, hash format and config are fixed, so every build makes the same commits, and the
 * person's own git config (signing, hooks, templates) is not used. The sample tasks store the hash
 * of the base commit and of the agent's commit (sample/tasks.json); a build that makes a different
 * commit stops with an error.
 *
 * With `onlyIfMissing`, a repository that already exists is left alone, so work done in it (such as
 * a fix during a demo) survives a server restart.
 */
export async function buildSampleRepos(root: string, options: { onlyIfMissing?: boolean } = {}): Promise<Record<string, string>> {
  const rootDir = resolve(root);
  await mkdir(rootDir, { recursive: true });
  const built: Record<string, string> = {};
  for (const task of SAMPLE_TASKS) {
    const dir = sampleRepository(rootDir, task.id);
    built[task.id] = dir;
    if (options.onlyIfMissing === true && (await isGitRepo(dir))) continue;
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await cp(join(SAMPLE_DIR, 'project'), dir, { recursive: true });
    await git(rootDir, dir, ['init', '--quiet', '--initial-branch=main', '--object-format=sha1']);
    // Never let a later git command fall through to a repository above this folder.
    if (!(await isGitRepo(dir))) throw new Error(`git init did not create a repository in ${dir}`);
    await git(rootDir, dir, ['add', '--all']);
    await git(rootDir, dir, ['commit', '--quiet', '--message', 'Base: tiny-shop-utils 1.0.0'], '2026-11-20T09:00:00Z');
    await git(rootDir, dir, ['tag', 'base']);
    const base = (await git(rootDir, dir, ['rev-parse', 'HEAD'])).trim();
    if (task.baseRef !== base) {
      throw new Error(
        `The sample base commit for ${task.id} is ${base}, but sample/tasks.json pins ${task.baseRef ?? 'nothing'}. ` +
          'If sample/project changed on purpose, put the new hash in sample/tasks.json and run the recorder again.',
      );
    }
    await cp(join(SAMPLE_DIR, 'changes', task.id), dir, { recursive: true });
    await git(rootDir, dir, ['add', '--all']);
    await git(rootDir, dir, ['commit', '--quiet', '--message', `Agent change: ${task.title}`], '2026-11-20T10:00:00Z');
    const commit = (await git(rootDir, dir, ['rev-parse', 'HEAD'])).trim();
    if (task.commit !== commit) {
      throw new Error(
        `The sample agent commit for ${task.id} is ${commit}, but sample/tasks.json pins ${task.commit}. ` +
          'If sample/project or sample/changes changed on purpose, put the new hash in sample/tasks.json and run the recorder again.',
      );
    }
  }
  return built;
}

/** Builds the sample repositories in a new temporary folder and returns it. */
export async function buildSampleReposInTemp(): Promise<{ root: string; repos: Record<string, string> }> {
  const root = await mkdtemp(join(tmpdir(), 'marrow-done-checker-'));
  return { root, repos: await buildSampleRepos(root) };
}

async function isGitRepo(dir: string): Promise<boolean> {
  try {
    return (await stat(join(dir, '.git'))).isDirectory();
  } catch {
    return false;
  }
}

async function git(ceiling: string, dir: string, args: string[], date?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    // No inherited GIT_DIR or similar may point these commands at another repository.
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: ceiling,
    GIT_AUTHOR_NAME: 'Sample Agent',
    GIT_AUTHOR_EMAIL: 'sample-agent@example.invalid',
    GIT_COMMITTER_NAME: 'Sample Agent',
    GIT_COMMITTER_EMAIL: 'sample-agent@example.invalid',
  };
  if (date !== undefined) {
    env['GIT_AUTHOR_DATE'] = date;
    env['GIT_COMMITTER_DATE'] = date;
  }
  const { stdout } = await run('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { env });
  return stdout;
}
