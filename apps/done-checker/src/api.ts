import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import type { StorageAdapter } from '@marrow/core';
import {
  ACTING_IDENTITY_HEADER,
  ACTING_ROLE_HEADER,
  createApp,
  makeHeaderIdentityProvider,
} from '@marrow/server';
import { createDoneCheckerApp } from './app.ts';
import { AGENT_IDENTITY, AGENT_ROLE, REVIEWER_ROLE } from './evidence.ts';
import type { CommandExecutor } from './executor.ts';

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
    'This is the local version. Its checks run the test and build commands written in each task, on this machine, and read the git diff themselves.',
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
  const marrow = await createApp(options.storage, appDef, makeHeaderIdentityProvider(), { demo: options.demo });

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

  // The checks run the commands a task names, so only a developer writes or rewords a task.
  const developerOnly = async (c: Context, next: Next) => {
    if (c.req.method === 'POST' && (actsAsAgent(c) || header(c, ACTING_ROLE_HEADER) !== REVIEWER_ROLE)) {
      return refuse(
        c,
        `Only a developer writes or changes a task, because the checks run the commands it names. Act as the role "${REVIEWER_ROLE}" to do this.`,
      );
    }
    return next();
  };
  app.use('/api/jobs', developerOnly);
  app.use('/api/jobs/:jobId/criteria/:criterionId', developerOnly);

  // A reset removes every task, so only a developer may reset, and never under the agent's
  // identity. The refusal comes before beforeReset, so a refused reset changes nothing.
  if (options.demo) {
    const beforeReset = options.beforeReset;
    app.use('/api/reset', async (c, next) => {
      if (c.req.method !== 'POST') return next();
      if (actsAsAgent(c) || header(c, ACTING_ROLE_HEADER) !== REVIEWER_ROLE) {
        return refuse(
          c,
          `Only a developer can reset the sample tasks, because a reset removes every other task. Act as the role "${REVIEWER_ROLE}" to do this. The coding agent ("${AGENT_IDENTITY}") never can.`,
        );
      }
      if (beforeReset !== undefined) await beforeReset();
      return next();
    });
  }

  app.route('/api', marrow);
  return app;
}

function header(c: Context, name: string): string {
  return (c.req.header(name) ?? '').trim();
}

function actsAsAgent(c: Context): boolean {
  return header(c, ACTING_IDENTITY_HEADER) === AGENT_IDENTITY || header(c, ACTING_ROLE_HEADER) === AGENT_ROLE;
}

function refuse(c: Context, message: string): Response {
  return c.json({ error: { code: 'ROLE_NOT_PERMITTED', message } }, 403);
}
