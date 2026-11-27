import type { EvidenceRenderers } from '@marrow/ui';
import type { Evidence } from '@marrow/ui';
import { commitOfPayload } from '../evidence.ts';

/**
 * How each evidence kind is shown. Evidence is what the agent submitted; the checks' own findings
 * (the command they ran, its exit code and output, and the real diff) are under "What the checks
 * found" on the same claim.
 */
export const EVIDENCE_RENDERERS: EvidenceRenderers = {
  'tests-pass': (evidence) => <CommandReport evidence={evidence} />,
  'build-passes': (evidence) => <CommandReport evidence={evidence} />,
  'files-changed': (evidence) => <FilesReport evidence={evidence} />,
};

function record(payload: unknown): Record<string, unknown> {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
}

/** The commit the claim is about. The checks clone exactly this commit. */
function ClaimedCommit({ payload }: { payload: Record<string, unknown> }) {
  const commit = commitOfPayload(payload);
  return (
    <p className="dc-report__commit">
      {commit === undefined ? (
        'The agent named no commit, so every check rejects this claim.'
      ) : (
        <>
          About commit <code>{commit}</code>. The checks clone exactly this commit, and every live claim of the task must name the same one.
        </>
      )}
    </p>
  );
}

function CommandReport({ evidence }: { evidence: Evidence }) {
  const payload = record(evidence.payload);
  const command = typeof payload['command'] === 'string' ? payload['command'] : null;
  const exitCode = typeof payload['exitCode'] === 'number' ? payload['exitCode'] : null;
  const outputTail = typeof payload['outputTail'] === 'string' ? payload['outputTail'] : null;
  const note = typeof payload['note'] === 'string' ? payload['note'] : null;
  const reported = command !== null || exitCode !== null || outputTail !== null;

  return (
    <div className="dc-report">
      <ClaimedCommit payload={payload} />
      {note !== null && <p className="dc-report__note">“{note}”</p>}
      {reported ? (
        <dl className="dc-report__facts">
          <div>
            <dt>Command the agent says it ran</dt>
            <dd>{command === null ? 'Not given' : <code>{command}</code>}</dd>
          </div>
          <div>
            <dt>Exit code the agent reports</dt>
            <dd>{exitCode === null ? 'Not given' : <code>{exitCode}</code>}</dd>
          </div>
          {outputTail !== null && (
            <div className="dc-report__output">
              <dt>Output the agent reports</dt>
              <dd>
                <pre>
                  <code>{outputTail}</code>
                </pre>
              </dd>
            </div>
          )}
        </dl>
      ) : (
        <p>The agent gave no command or output of its own.</p>
      )}
      <p className="dc-report__trust">
        The checks do not use these values. They run the command written in the task and judge its real exit code and output.
      </p>
    </div>
  );
}

function FilesReport({ evidence }: { evidence: Evidence }) {
  const payload = record(evidence.payload);
  const files = Array.isArray(payload['files']) ? payload['files'].filter((f): f is string => typeof f === 'string') : null;
  const note = typeof payload['note'] === 'string' ? payload['note'] : null;
  return (
    <div className="dc-report">
      <ClaimedCommit payload={payload} />
      {note !== null && <p className="dc-report__note">“{note}”</p>}
      {files === null || files.length === 0 ? (
        <p>The agent listed no files.</p>
      ) : (
        <>
          <p>Files the agent says it changed:</p>
          <ul className="dc-report__files">
            {files.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="dc-report__trust">
        The checks compare this list, and the files the task names, with the committed change: every file that differs between the
        task's base commit and the commit this claim names. Their findings are below.
      </p>
    </div>
  );
}
