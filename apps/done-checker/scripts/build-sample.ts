// Builds the throwaway git repositories for the sample tasks and prints where they are.
//
//   pnpm --filter @marrow/done-checker sample [folder]
//
// Without a folder, a new temporary folder is used. Each repository has the sample project as its
// base commit (tag "base") and the agent's change as the commit after it.

import { buildSampleRepos, buildSampleReposInTemp } from '../src/sample-repos.ts';

const target = process.argv[2];
const repos = target === undefined ? (await buildSampleReposInTemp()).repos : await buildSampleRepos(target);
for (const [task, path] of Object.entries(repos)) console.log(`${task}\t${path}`);
