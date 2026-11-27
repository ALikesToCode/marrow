import { Component, type ReactNode } from 'react';
import { labelFor } from '../format';
import { useLabels } from '../hooks/use-labels';
import type { Evidence, EvidenceRenderer, EvidenceRenderers } from '../types';

export interface EvidenceSlotProps {
  evidence: Evidence;
  /** Renderers keyed by evidence kind. Kinds without one are shown as formatted JSON. */
  renderers?: EvidenceRenderers | undefined;
}

/** Shows one claim's evidence: the app's renderer for its kind, or the raw data. */
export function EvidenceSlot({ evidence, renderers }: EvidenceSlotProps) {
  const labels = useLabels();
  const renderer: EvidenceRenderer | undefined =
    renderers && Object.hasOwn(renderers, evidence.evidenceKind)
      ? renderers[evidence.evidenceKind]
      : undefined;
  const raw = <RawEvidence payload={evidence.payload} emptyText={labels.noPayload} />;

  return (
    <div className="marrow-evidence" data-evidence-kind={evidence.evidenceKind}>
      <p className="marrow-evidence__kind">
        {labels.evidenceKindLabel}: {labelFor(labels, 'evidenceKind', evidence.evidenceKind)}
      </p>
      {renderer ? (
        <RendererBoundary
          fallback={
            <>
              <p className="marrow-evidence__fallback-note">{labels.evidenceRendererFailed}</p>
              {raw}
            </>
          }
        >
          <AppRenderer renderer={renderer} evidence={evidence} />
        </RendererBoundary>
      ) : (
        raw
      )}
    </div>
  );
}

/** Calls the app's renderer inside its own render, so the boundary above can catch a throw. */
function AppRenderer({ renderer, evidence }: { renderer: EvidenceRenderer; evidence: Evidence }) {
  return <>{renderer(evidence)}</>;
}

function RawEvidence({ payload, emptyText }: { payload: unknown; emptyText: string }) {
  const text = payload === undefined ? undefined : JSON.stringify(payload, null, 2);
  if (text === undefined) return <p className="marrow-evidence__empty">{emptyText}</p>;
  return (
    <pre className="marrow-evidence__raw">
      <code>{text}</code>
    </pre>
  );
}

/** Keeps a failing app renderer from taking the rest of the screen down with it. */
class RendererBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
