// Names shared by the app definition, the CLI, the MCP server and the web screens. This file has no
// imports, so the CLI and the MCP server can load it under plain Node.

/** The evidence kinds an agent can claim with. Each kind has its own checks in app.ts. */
export const EVIDENCE_KINDS = ['tests-pass', 'build-passes', 'files-changed'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(value);
}

/** The identity the coding agent acts under, and its role. Neither may record a verdict. */
export const AGENT_IDENTITY = 'coding-agent';
export const AGENT_ROLE = 'agent';

/** The only role that may record a verdict, create a task or change a criterion. */
export const REVIEWER_ROLE = 'developer';

/** Roles offered in the acting-as bar of the web screens. */
export const ACTING_ROLES = [REVIEWER_ROLE, AGENT_ROLE, 'viewer'] as const;

/**
 * Payload of a `tests-pass` or `build-passes` claim: what the agent says it ran and saw. Every
 * field is optional. The checks never read it; they run the command written in the task.
 */
export interface CommandReport {
  command?: string;
  exitCode?: number;
  outputTail?: string;
  note?: string;
}

/**
 * Payload of a `files-changed` claim: the files the agent says it changed, relative to the task's
 * repository. The checks compare this list with the real diff.
 */
export interface FilesReport {
  files: string[];
  note?: string;
}

/** Splits the task's "files the change must touch" field: commas or new lines between paths. */
export function parseFileList(text: string | undefined): string[] {
  if (text === undefined) return [];
  const seen = new Set<string>();
  for (const part of text.split(/[,\n]/)) {
    const path = normalisePath(part);
    if (path !== '') seen.add(path);
  }
  return [...seen];
}

/** Trims a repository-relative path and drops a leading "./". */
export function normalisePath(path: string): string {
  return path.trim().replace(/^(\.\/)+/, '');
}
