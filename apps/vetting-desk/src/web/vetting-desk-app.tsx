import { useEffect, useState } from 'react';
import { JobDetail, JobList, LabelsProvider, ReviewQueue } from '@marrow/ui';
import { vettingDesk } from '../app';
import { actingAs, client } from './client';
import { PersonaBar } from './persona-bar';
import { evidenceRenderers } from './renderers';

type Route = { name: 'jobs' } | { name: 'queue' } | { name: 'job'; jobId: string } | { name: 'missing' };

export function routeOf(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { name: 'jobs' };
  if (pathname === '/queue') return { name: 'queue' };
  const job = /^\/jobs\/([^/]+)$/.exec(pathname);
  if (job?.[1]) {
    try {
      return { name: 'job', jobId: decodeURIComponent(job[1]) };
    } catch {
      return { name: 'missing' };
    }
  }
  return { name: 'missing' };
}

const TITLES: Record<Route['name'], string> = {
  jobs: 'Deliverables to vet',
  queue: 'Review queue',
  job: 'Deliverable',
  missing: 'Page not found',
};

const allowedRoles = vettingDesk.gatePolicy.allowedRoles;

/** The vetting desk: a short header, the act-as switch, and one of the shared Marrow screens. */
export function VettingDeskApp() {
  const route = routeOf(window.location.pathname);

  useEffect(() => {
    document.title = `${TITLES[route.name]} · Vetting desk`;
  }, [route.name]);

  return (
    <LabelsProvider labels={vettingDesk.labels}>
      <a className="vd-skip" href="#main">
        Skip to the main content
      </a>
      <header className="vd-header">
        <div className="vd-header__top">
          <h1 className="vd-brand">
            <a href="/">Vetting desk</a>
          </h1>
          <nav aria-label="Main">
            <ul className="vd-nav">
              <li>
                <a href="/" aria-current={route.name === 'jobs' ? 'page' : undefined}>
                  Deliverables
                </a>
              </li>
              <li>
                <a href="/queue" aria-current={route.name === 'queue' ? 'page' : undefined}>
                  Review queue
                </a>
              </li>
            </ul>
          </nav>
        </div>
        <p className="vd-intro">
          Each deliverable comes with a checklist. The officer who writes it gives each item a rule: the kind of
          evidence it takes and where in the deliverable to look. Every claim on an item with no rule is turned
          away. An agent reads the deliverable and claims each item with the kind of evidence its rule names. Checks read the deliverable itself and turn away a claim
          whose quote is not in the section the rule names, whose figures are not the column the rule names or
          do not add up to the stated total, or whose date, read after the label the rule names, is after the
          due date. You decide every claim that is left: accept it, or return it with a reason. A deliverable is
          signed off only when you have accepted a claim for every item.
        </p>
        <div className="vd-header__controls">
          <PersonaBar store={actingAs} />
          <ResetControl />
        </div>
      </header>
      <main id="main" className="vd-main">
        <Screen route={route} />
      </main>
      <footer className="vd-footer">
        <p>All programmes, organisations, places, people and figures here are invented for the demo.</p>
      </footer>
    </LabelsProvider>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'jobs':
      return <JobList client={client} />;
    case 'queue':
      return (
        <ReviewQueue
          client={client}
          actingAsStore={actingAs}
          allowedRoles={allowedRoles}
          evidenceRenderers={evidenceRenderers}
        />
      );
    case 'job':
      return (
        <JobDetail
          client={client}
          jobId={route.jobId}
          actingAsStore={actingAs}
          allowedRoles={allowedRoles}
          evidenceRenderers={evidenceRenderers}
        />
      );
    case 'missing':
      return (
        <section className="marrow-ui">
          <h2>Page not found</h2>
          <p>
            There is no page at this address. <a href="/">Go to the deliverables</a>.
          </p>
        </section>
      );
  }
}

type ResetPhase = { kind: 'idle' } | { kind: 'resetting' } | { kind: 'error'; message: string };

/** Restores the sample jobs. Shown only when the server runs in demo mode. */
function ResetControl() {
  const [demo, setDemo] = useState(false);
  const [phase, setPhase] = useState<ResetPhase>({ kind: 'idle' });

  useEffect(() => {
    let live = true;
    fetch('/api/info')
      .then((response) => (response.ok ? response.json() : null))
      .then((info: unknown) => {
        if (live) setDemo(typeof info === 'object' && info !== null && (info as { demo?: unknown }).demo === true);
      })
      .catch(() => {
        // Without the info route there is no reset button; the screens still work.
      });
    return () => {
      live = false;
    };
  }, []);

  if (!demo) return null;

  async function reset() {
    setPhase({ kind: 'resetting' });
    try {
      await client.reset();
      window.location.reload();
    } catch (error) {
      setPhase({
        kind: 'error',
        message: error instanceof Error ? error.message : 'The demo could not be reset. Try again.',
      });
    }
  }

  return (
    <div className="vd-reset">
      <button
        type="button"
        className="marrow-button"
        onClick={() => void reset()}
        disabled={phase.kind === 'resetting'}
      >
        Reset the demo
      </button>
      <p className="vd-reset__note">Removes every job, then puts the three sample deliverables back as they were.</p>
      <p role="status" className="vd-reset__status">
        {phase.kind === 'resetting' ? 'Restoring the sample deliverables…' : ''}
      </p>
      {phase.kind === 'error' && (
        <p role="alert" className="vd-reset__error">
          {phase.message}
        </p>
      )}
    </div>
  );
}
