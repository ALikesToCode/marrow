// The commit a claim is about, read on this machine for the CLI and the MCP server. Both run
// where the agent works, next to the task's repository, and send the server a full hash; the
// server never resolves a branch name or HEAD itself, so the claim says exactly what it is about.

import type { JobState } from '@marrow/core';
import { DEFAULT_MAX_OUTPUT_BYTES } from './executor.ts';
import { isCommitHash, resolveClaimCommit } from './git.ts';
import type { PinResult } from './git.ts';
import { LocalExecutor } from './local-executor.ts';

const LIMITS = { timeoutMs: 30_000, maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES };

/**
 * The full hash of the commit to claim: `ref` when it is already a full hash, otherwise `ref` (or
 * HEAD when it is left out) resolved with `git rev-parse` in the task's repository, with the same
 * hardened git settings the checks use.
 */
export async function commitToClaim(task: JobState, ref: string | undefined): Promise<PinResult> {
  const named = ref?.trim() ?? '';
  if (isCommitHash(named)) return { ok: true, commit: named };
  const repository = task.spec.fields['repository'];
  const resolved = await resolveClaimCommit(new LocalExecutor(), typeof repository === 'string' ? repository : '', named, LIMITS);
  if (resolved.ok) return resolved;
  return { ok: false, reason: `Could not read the commit to claim: ${resolved.reason}` };
}
