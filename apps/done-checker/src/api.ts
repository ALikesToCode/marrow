import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { checkContractAuthor, isAgentIdentity } from '@marrow/core';
import type { AppDefinition, StorageAdapter } from '@marrow/core';
import {
  ACTING_IDENTITY_HEADER,
  ACTING_ROLE_HEADER,
  HTTP_STATUS,
  MAX_WRITE_ATTEMPTS,
  createApp,
  makeHeaderIdentityProvider,
} from '@marrow/server';
import type { ServerErrorCode } from '@marrow/server';
import { createDoneCheckerApp, demoRunWorstCaseMs } from './app.ts';
import { AGENT_IDENTITY, AGENT_ROLE, EVIDENCE_KINDS, REVIEWER_ROLE } from './evidence.ts';
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS } from './executor.ts';
import type { CommandExecutor } from './executor.ts';
import { pinBase } from './git.ts';

/** `local`: the checks run commands on this machine. `recorded`: they replay recorded results. */
export type ExecutionMode = 'local' | 'recorded';

export interface DoneCheckerApiOptions {
  storage: StorageAdapter;
  executor: CommandExecutor;
  mode: ExecutionMode;
  /** Where the sample tasks' repositories are. */
  sampleRepoRoot: string;
  /**
   * Registers POST /api/reset, which removes every task and puts the sample tasks back. Only a
   * developer may reset, never the coding agent. The hosted demo turns it on; the local server
   * only when asked to.
   */
  demo: boolean;
  /** Runs before a demo reset stores the sample tasks again, such as rebuilding their repositories. */
  beforeReset?: () => Promise<void>;
  timeoutMs?: number;
}

/** What GET /api/about returns, so the screens can say where results come from. */
export interface AboutBody {
  app: 'done-checker';
  mode: ExecutionMode;
  demo: boolean;
  agentIdentity: string;
  reviewerRole: string;
  modeNote: string;
}

export const MODE_NOTES: Record<ExecutionMode, string> = {
  local:
    "This is the local version. Its checks clone the commit each claim names on this machine, run the test and build commands written in each task in the clone, and read the change there themselves.",
  recorded:
    'This hosted demo cannot run commands. Its checks replay results recorded by running the local done-checker on the invented sample project. Run it locally to re-run the commands.',
};

export const HOSTED_TASKS_REFUSAL =
  "The hosted demo does not take new tasks or changes to a task's criteria. It replays recorded runs of the sample " +
  "tasks and cannot run a new task's commands. Run the done-checker locally to write your own tasks.";

/**
 * The done-checker's HTTP API: the Marrow server under `/api`, plus `GET /api/about` and two policy
 * guards in front of it. The same app runs on Node (src/server-node.ts) and Workers (src/worker.ts).
 */
export async function createDoneCheckerApi(options: DoneCheckerApiOptions): Promise<Hono> {
  const appDef = createDoneCheckerApp({
    executor: options.executor,
    sampleRepoRoot: options.sampleRepoRoot,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const staleRunAfterMs = staleRunLimitMs(options.mode, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const marrow = await createApp(options.storage, appDef, makeHeaderIdentityProvider(), {
    demo: options.demo,
    ...(staleRunAfterMs === undefined ? {} : { staleRunAfterMs }),
  });

  const app = new Hono();
  app.get('/api/about', (c) =>
    c.json({
      app: 'done-checker',
      mode: options.mode,
      demo: options.demo,
      agentIdentity: appDef.agentIdentity,
      reviewerRole: REVIEWER_ROLE,
      modeNote: MODE_NOTES[options.mode],
    } satisfies AboutBody),
  );

  // The agent may fetch tasks and submit claims. It never records a verdict, whatever role it sends.
  app.use('/api/jobs/:jobId/claims/:claimId/verdict', async (c, next) => {
    if (c.req.method === 'POST' && actsAsAgent(c)) {
      return refuse(
        c,
        `The coding agent ("${AGENT_IDENTITY}") may submit claims but never records a verdict. A developer accepts or returns each claim.`,
      );
    }
    return next();
  });

  // The hosted demo replays recordings of the sample tasks and cannot run a new task's commands, so
  // it takes no new task and no criterion change, from anyone. Its screens hide the form too.
  if (options.mode === 'recorded') {
    const hostedRefusal = (c: Context) => c.json({ error: { code: 'NOT_IN_HOSTED_DEMO', message: HOSTED_TASKS_REFUSAL } }, 403);
    app.post('/api/jobs', hostedRefusal);
    app.post('/api/jobs/:jobId/criteria/:criterionId', hostedRefusal);
  }

  // The checks run the commands a task names, so only a developer writes or rewords a task. The
  // whole acting identity is checked here, before the done-checker does anything with the request.
  const taskWriterRefusal = (c: Context) =>
    contractWriterRefusal(
      c,
      appDef,
      `Only a developer writes or changes a task, because the checks run the commands it names. Act as the role "${REVIEWER_ROLE}" to do this.`,
    );
  const developerOnly = async (c: Context, next: Next) => {
    if (c.req.method === 'POST') {
      const refused = taskWriterRefusal(c);
      if (refused !== null) return refused;
    }
    return next();
  };
  app.use('/api/jobs', developerOnly);
  app.use('/api/jobs/:jobId/criteria/:criterionId', developerOnly);

  // Locally, every criterion of a new task must name the evidence kind that proves it, and the
  // task's base is resolved once, here, to a full commit hash, which is what the task stores. Hono
  // cannot hand a rewritten body to next(), so this sends the rewritten request to the Marrow app
  // itself.
  if (options.mode === 'local') {
    const limits = { timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES };
    app.post('/api/jobs', async (c) => {
      // Pinning the base runs git in the folder the task names, so nothing happens before this.
      const refused = taskWriterRefusal(c);
      if (refused !== null) return refused;
      const text = await c.req.text();
      const body = parseJson(text);
      const fields = taskFields(body);
      // Anything that is not a task with a repository goes on as it came; Marrow says what is wrong.
      if (fields === null) return forward(c, marrow, '/jobs', text);
      const unbound = criterionWithoutKind(body);
      if (unbound !== null) return c.json({ error: { code: 'SPEC_SHAPE_INVALID', message: unbound } }, 400);
      const pinned = await pinBase(options.executor, fields['repository'] as string, stringOrUndefined(fields['baseRef']), limits);
      if (!pinned.ok) {
        return c.json({ error: { code: 'SPEC_SHAPE_INVALID', message: `${pinned.reason} Correct the task and save it again.` } }, 400);
      }
      fields['baseRef'] = pinned.commit;
      return forward(c, marrow, '/jobs', JSON.stringify(body));
    });
  }

  // A reset removes every task, so only a developer may reset, and never under the agent's
  // identity. Every refusal Marrow would give comes before beforeReset, so a refused reset changes
  // nothing.
  if (options.demo) {
    const beforeReset = options.beforeReset;
    app.use('/api/reset', async (c, next) => {
      if (c.req.method !== 'POST') return next();
      const refused = contractWriterRefusal(
        c,
        appDef,
        `Only a developer can reset the sample tasks, because a reset removes every other task. Act as the role "${REVIEWER_ROLE}" to do this. The coding agent ("${AGENT_IDENTITY}") never can.`,
      );
      if (refused !== null) return refused;
      if (beforeReset !== undefined) await beforeReset();
      return next();
    });
  }

  app.route('/api', marrow);
  return app;
}

/**
 * How long a demo agent run may stay running before a new run may replace it, or undefined for the
 * skeleton's default of 10 minutes.
 *
 * Locally, a run waits on real checks. demoRunWorstCaseMs is the longest one pass of the run can
 * take with every phase of every check at its timeout: 14 timeouts, 28 minutes at 120 seconds. A
 * claim whose append meets another write to the task runs its checks again, up to
 * MAX_WRITE_ATTEMPTS (4) times, so the true worst case is four times that, 112 minutes. A quarter
 * more covers the second each stopped command may take to close its output, process start-up and
 * storage, and the result is rounded up to whole minutes: 140 minutes at the default timeout. The
 * cost is that a run whose server died blocks the demo agent on that task for that long (a demo
 * reset clears it); claims through the CLI and the MCP server are not held up. A shorter limit
 * would let a second run start beside one still running.
 *
 * The hosted demo replays recordings, so its checks take milliseconds and the default is ample.
 */
export function staleRunLimitMs(mode: ExecutionMode, timeoutMs: number): number | undefined {
  if (mode === 'recorded') return undefined;
  const worst = demoRunWorstCaseMs(timeoutMs) * MAX_WRITE_ATTEMPTS;
  return Math.ceil((worst * 1.25) / 60_000) * 60_000;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The spec fields of a create-task body, when it has a repository to pin a base in. */
function taskFields(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || !isRecord(body['spec']) || !isRecord(body['spec']['fields'])) return null;
  const fields = body['spec']['fields'];
  return typeof fields['repository'] === 'string' ? fields : null;
}

/**
 * Why a new task's criteria cannot be stored, or null. A criterion with no rule would take any
 * evidence kind, so the agent could choose which checks prove it. The done-checker's checks read
 * the commands and files from the task, so a rule takes no params. Malformed criteria and unknown
 * kinds are left to Marrow, which says what is wrong.
 */
function criterionWithoutKind(body: unknown): string | null {
  const criteria = isRecord(body) ? body['criteria'] : undefined;
  if (!Array.isArray(criteria)) return null;
  for (const [i, criterion] of criteria.entries()) {
    if (typeof criterion !== 'string' && !isRecord(criterion)) continue;
    const wording = typeof criterion === 'string' ? criterion : criterion['wording'];
    const rule = typeof criterion === 'string' ? undefined : criterion['rule'];
    const which = `Criterion ${i + 1}${typeof wording === 'string' ? ` ("${wording}")` : ''}`;
    if (rule === undefined || rule === null) {
      return (
        `${which} names no evidence kind, so the agent could choose which checks prove it. Give each criterion a rule ` +
        `with the kind that proves it, such as { "wording": "The tests pass.", "rule": { "evidenceKind": "tests-pass" } }. ` +
        `The kinds are ${EVIDENCE_KINDS.join(', ')}.`
      );
    }
    if (isRecord(rule) && isRecord(rule['params']) && Object.keys(rule['params']).length > 0) {
      return `${which} has rule params, but the done-checker's checks take none: they read the commands and files from the task. Leave params out.`;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

interface FetchTarget {
  fetch(request: Request, env?: unknown): Response | Promise<Response>;
}

/** Sends the request on to `target` at `path` with a new body, keeping its headers (the acting identity). */
async function forward(c: Context, target: FetchTarget, path: string, body: string): Promise<Response> {
  const url = new URL(c.req.url);
  url.pathname = path;
  const headers = new Headers(c.req.raw.headers);
  headers.delete('content-length');
  return target.fetch(new Request(url, { method: c.req.method, headers, body }), c.env);
}

function header(c: Context, name: string): string {
  return (c.req.header(name) ?? '').trim();
}

/** The agent's identity, trimmed and in any case as Marrow compares it, or the agent role. */
function actsAsAgent(c: Context): boolean {
  return isAgentIdentity(AGENT_IDENTITY, header(c, ACTING_IDENTITY_HEADER)) || header(c, ACTING_ROLE_HEADER) === AGENT_ROLE;
}

function refuse(c: Context, message: string): Response {
  return c.json({ error: { code: 'ROLE_NOT_PERMITTED', message } }, 403);
}

/**
 * The skeleton's limit on an acting identity. It is MAX_IDENTITY_LENGTH in
 * skeleton/server/src/claim-intake.ts, which @marrow/server does not export.
 */
const MAX_IDENTITY_LENGTH = 256;

/** Reads the acting identity and role exactly as the Marrow app does (src/api.ts gives it this provider). */
const readActing = makeHeaderIdentityProvider();

/**
 * The response refusing a request that may not write or change a task or reset the demo, or null
 * when it may. These are Marrow's own rules, in Marrow's order, checked before the done-checker
 * does anything with the request (pin a base, rebuild the sample repositories): the
 * X-Acting-Identity header is present (the factory's cross-site guard), the identity is not blank
 * and at most 256 characters (checkActingIdentity), then core's checkContractAuthor: not the agent
 * identity, in a role the gate policy lets review. The skeleton's checkContractWriter and
 * checkActingIdentity are not exported, so the first three rules are mirrored here; the last two
 * are core's own function. `refusal` replaces the message of a refused identity or role.
 */
function contractWriterRefusal(c: Context, appDef: AppDefinition, refusal: string): Response | null {
  if (c.req.header(ACTING_IDENTITY_HEADER) === undefined) {
    return problem(
      c,
      'IDENTITY_HEADER_MISSING',
      `This ${c.req.method} request has no ${ACTING_IDENTITY_HEADER} header. Send every write with one; a page on another site cannot add it.`,
    );
  }
  const acting = readActing({ header: (name) => c.req.header(name) });
  if (acting.identity.trim() === '') {
    return problem(c, 'IDENTITY_MISSING', `No acting identity was given. Act as a named identity of 1 to ${MAX_IDENTITY_LENGTH} characters, then try again.`);
  }
  if (acting.identity.length > MAX_IDENTITY_LENGTH) {
    return problem(
      c,
      'IDENTITY_MISSING',
      `The acting identity is ${acting.identity.length} characters long; the limit is ${MAX_IDENTITY_LENGTH}. Act as a named identity of 1 to ${MAX_IDENTITY_LENGTH} characters, then try again.`,
    );
  }
  const refused = checkContractAuthor(appDef, acting);
  return refused === null ? null : problem(c, refused.code, refusal);
}

function problem(c: Context, code: ServerErrorCode, message: string): Response {
  return c.json({ error: { code, message } }, HTTP_STATUS[code]);
}
