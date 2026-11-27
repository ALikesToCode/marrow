import { useEffect, useId, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  ACTING_AS_DISCLAIMER,
  ApiError,
  JobDetail,
  JobList,
  LabelsProvider,
  ReviewQueue,
  createActingAsStore,
  createApiClient,
  useActingAs,
} from '@marrow/ui';
import type { ActingAsStore, ActingIdentity } from '@marrow/ui';
import type { AboutBody } from '../api.ts';
import { LABELS } from '../app.ts';
import { ACTING_ROLES, AGENT_IDENTITY, AGENT_ROLE, REVIEWER_ROLE } from '../evidence.ts';
import { NewTask } from './new-task.tsx';
import { EVIDENCE_RENDERERS } from './renderers.tsx';

const PRESETS: Array<ActingIdentity & { label: string; note: string }> = [
  { identity: 'dev-reviewer', role: REVIEWER_ROLE, label: 'Developer', note: 'writes tasks, accepts or returns claims' },
  { identity: AGENT_IDENTITY, role: AGENT_ROLE, label: 'Coding agent', note: 'submits claims, refused at the review gate' },
  { identity: 'visitor', role: 'viewer', label: 'Viewer', note: 'reads only' },
];

const actingAs = createActingAsStore({ storageKey: 'done-checker.acting-as', defaultActingAs: PRESETS[0]! });
const client = createApiClient({ baseUrl: '/api', getActingAs: actingAs.get });

type Route = { name: 'tasks' } | { name: 'review' } | { name: 'new' } | { name: 'job'; id: string } | { name: 'missing' };

function routeOf(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { name: 'tasks' };
  if (pathname === '/review') return { name: 'review' };
  if (pathname === '/new') return { name: 'new' };
  const job = /^\/jobs\/([^/]+)$/.exec(pathname);
  if (job?.[1] !== undefined) return { name: 'job', id: decodeURIComponent(job[1]) };
  return { name: 'missing' };
}

function navigate(href: string) {
  window.history.pushState(null, '', href);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Follows links inside the app without a page load. */
function onLinkClick(event: ReactMouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element).closest('a');
  if (anchor === null || anchor.target !== '' || anchor.hasAttribute('download')) return;
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin || url.pathname.startsWith('/api')) return;
  if (url.pathname === window.location.pathname && url.hash !== '') return;
  event.preventDefault();
  navigate(url.pathname + url.search + url.hash);
}

function usePath(): string {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  return path;
}

type AboutState = { status: 'loading' } | { status: 'ok'; about: AboutBody } | { status: 'error' };

function useAbout(): AboutState {
  const [state, setState] = useState<AboutState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    fetch('/api/about', { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const about = (await response.json()) as AboutBody;
        if (live) setState({ status: 'ok', about });
      })
      .catch(() => live && setState({ status: 'error' }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export function App() {
  const route = routeOf(usePath());
  const about = useAbout();
  const local = about.status === 'ok' && about.about.mode === 'local';

  return (
    <LabelsProvider labels={LABELS}>
      <div className="dc-app marrow-ui" onClick={onLinkClick}>
        <a className="dc-skip" href="#main">
          Skip to the content
        </a>
        <section className="dc-demo" aria-labelledby="dc-demo-title">
          <div className="dc-demo__inner">
            <p id="dc-demo-title" className="dc-demo__tag">
              <span>Demo controls</span>
            </p>
            <PresetBar store={actingAs} />
            {about.status === 'ok' && about.about.demo && <ResetButton local={local} />}
          </div>
        </section>
        <header className="dc-header">
          <div className="dc-bar">
            <h1 className="dc-brand">
              <a href="/">
                <span className="dc-brand__on">marrow /</span> done-checker
              </a>
            </h1>
            <nav className="dc-nav" aria-label="Done-checker">
              <NavLink href="/" current={route.name === 'tasks'}>
                Tasks
              </NavLink>
              <NavLink href="/review" current={route.name === 'review'}>
                Review queue
              </NavLink>
              {local && (
                <NavLink href="/new" current={route.name === 'new'}>
                  Write a task
                </NavLink>
              )}
            </nav>
            {route.name !== 'tasks' && <ModeChip about={about} />}
          </div>
          {route.name === 'tasks' ? (
            <div className="dc-hero">
              <p className="dc-hero__title">Check a coding agent’s “done” before you sign it off</p>
              <p className="dc-lede">
                You write the task: what to change, the test and build commands, and the files the change must touch. The coding agent
                claims each criterion is met, about one commit. The checks do not take its word: they clone exactly that commit, run your
                commands in the clone and read the change themselves, and reject any claim the results contradict, or that names another
                commit than the task’s other live claims. Every claim that survives
                waits for you to accept or return it, with a reason. The agent can submit claims but cannot record a verdict.
              </p>
              <ModeBanner about={about} />
            </div>
          ) : (
            about.status === 'error' && <ModeBanner about={about} />
          )}
        </header>
        <main id="main" tabIndex={-1} className="dc-main">
          {route.name === 'tasks' && <JobList client={client} />}
          {route.name === 'review' && (
            <ReviewQueue client={client} actingAsStore={actingAs} allowedRoles={ACTING_ROLES} evidenceRenderers={EVIDENCE_RENDERERS} />
          )}
          {route.name === 'job' && (
            <JobDetail
              key={route.id}
              client={client}
              jobId={route.id}
              actingAsStore={actingAs}
              allowedRoles={ACTING_ROLES}
              evidenceRenderers={EVIDENCE_RENDERERS}
            />
          )}
          {route.name === 'new' &&
            (local ? (
              <NewTask client={client} onCreated={(jobId) => navigate(`/jobs/${encodeURIComponent(jobId)}`)} />
            ) : (
              <p>Tasks are written in the local version, because its checks run the commands a task names.</p>
            ))}
          {route.name === 'missing' && (
            <p>
              There is no page here. <a href="/">Go to the tasks.</a>
            </p>
          )}
        </main>
      </div>
    </LabelsProvider>
  );
}

function NavLink({ href, current, children }: { href: string; current: boolean; children: string }) {
  return (
    <a href={href} aria-current={current ? 'page' : undefined}>
      {children}
    </a>
  );
}

/** The mode in a few words, for pages other than the task list, which shows it in full. */
function ModeChip({ about }: { about: AboutState }) {
  if (about.status !== 'ok') return null;
  const recorded = about.about.mode === 'recorded';
  return (
    <p className={`dc-mode ${recorded ? 'dc-mode--recorded' : 'dc-mode--local'}`}>
      <span className="dc-mode__dot" aria-hidden="true" />
      {recorded ? 'Hosted demo, recorded results' : 'Local version, live runs'}
    </p>
  );
}

function ModeBanner({ about }: { about: AboutState }) {
  if (about.status === 'loading') return null;
  if (about.status === 'error') {
    return (
      <p className="dc-banner dc-banner--problem" role="status">
        The done-checker API did not answer. Start it with <code>pnpm --filter @marrow/done-checker dev</code>.
      </p>
    );
  }
  const recorded = about.about.mode === 'recorded';
  return (
    <p className={`dc-banner ${recorded ? 'dc-banner--recorded' : 'dc-banner--local'}`}>
      <strong>{recorded ? 'Hosted demo, recorded results.' : 'Local version, live runs.'}</strong> {about.about.modeNote}
    </p>
  );
}

function PresetBar({ store }: { store: ActingAsStore }) {
  const { actingAs: current, setActingAs } = useActingAs(store);
  const noteId = useId();
  return (
    <div className="dc-presets" role="group" aria-label="Act as" aria-describedby={noteId}>
      <span className="dc-presets__label">Act as:</span>
      <span className="dc-presets__options">
        {PRESETS.map((preset) => {
          const pressed = current.identity === preset.identity && current.role === preset.role;
          return (
            <button
              key={preset.role}
              type="button"
              className="dc-preset"
              aria-pressed={pressed}
              onClick={() => setActingAs({ identity: preset.identity, role: preset.role })}
            >
              {preset.label}
              <span className="dc-presets__note"> ({preset.note})</span>
            </button>
          );
        })}
      </span>
      <p id={noteId} className="dc-presets__disclaimer">
        {ACTING_AS_DISCLAIMER}
      </p>
    </div>
  );
}

function ResetButton({ local }: { local: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [problem, setProblem] = useState('The reset failed. Try again.');
  const warning = local
    ? 'Reset puts the sample tasks and their repositories back and removes every other task. Reset now?'
    : 'Reset puts the sample tasks back as they started. Reset now?';

  async function reset() {
    if (!window.confirm(warning)) return;
    setState('busy');
    try {
      await client.reset();
      window.location.assign('/');
    } catch (error) {
      // Only a developer may reset; the server's message says so.
      setProblem(error instanceof ApiError ? error.message : 'The reset failed. Try again.');
      setState('failed');
    }
  }

  return (
    <div className="dc-reset">
      <button type="button" className="dc-button" onClick={reset} disabled={state === 'busy'}>
        {state === 'busy' ? 'Resetting…' : 'Reset the sample tasks'}
      </button>
      {state === 'failed' && (
        <span role="alert" className="dc-problem">
          {problem}
        </span>
      )}
    </div>
  );
}
