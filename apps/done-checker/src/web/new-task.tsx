import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '@marrow/ui';
import type { ApiClient } from '@marrow/ui';
import { EVIDENCE_KINDS } from '../evidence.ts';
import type { EvidenceKind } from '../evidence.ts';

/** What each evidence kind makes the checks do, as the form offers it. */
const KIND_CHOICES: Record<EvidenceKind, string> = {
  'tests-pass': 'Tests pass: the checks run the test command',
  'build-passes': 'Build passes: the checks run the build command',
  'files-changed': "Files changed: the checks compare the change with the named files and the agent's list",
};

interface CriterionRow {
  key: number;
  wording: string;
  evidenceKind: EvidenceKind;
}

const DEFAULT_CRITERIA: Array<Omit<CriterionRow, 'key'>> = [
  { wording: 'The tests pass.', evidenceKind: 'tests-pass' },
  { wording: 'The build passes.', evidenceKind: 'build-passes' },
  { wording: 'The change touches every file the task names, and the agent lists exactly the files it changed.', evidenceKind: 'files-changed' },
];

interface Field {
  name: 'change' | 'repository' | 'baseRef' | 'setupCommand' | 'testCommand' | 'buildCommand' | 'expectedFiles';
  label: string;
  hint: string;
  required?: boolean;
  multiline?: boolean;
}

const FIELDS: Field[] = [
  { name: 'change', label: 'What to change', hint: 'What the agent must do, in a sentence or two.', required: true, multiline: true },
  {
    name: 'repository',
    label: 'Repository folder',
    hint: "The full path of the repository's top folder (the one that holds .git) on this machine. The checks clone its committed work and run the commands in the clone.",
    required: true,
  },
  {
    name: 'baseRef',
    label: 'Base commit (optional)',
    hint: "A branch, tag or commit. Saving stores its commit hash, so it cannot move later. Left empty, the base is the repository's HEAD now. The change is every file that differs between the base and the agent's last commit; uncommitted changes do not count.",
  },
  { name: 'setupCommand', label: 'Setup command (optional)', hint: 'Run in the clone before the test or build command, for example: npm ci' },
  { name: 'testCommand', label: 'Test command (optional)', hint: 'Run in the clone for a "tests pass" claim, for example: pnpm test' },
  { name: 'buildCommand', label: 'Build command (optional)', hint: 'Run in the clone for a "build passes" claim.' },
  { name: 'expectedFiles', label: 'Files the change must touch (optional)', hint: 'Paths relative to the repository, separated by commas or new lines.', multiline: true },
];

/** The form a developer writes a task with. Only shown by the local version. */
export function NewTask({ client, onCreated }: { client: ApiClient; onCreated: (jobId: string) => void }) {
  const formId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  const nextKey = useRef(DEFAULT_CRITERIA.length);
  const [criteria, setCriteria] = useState<CriterionRow[]>(DEFAULT_CRITERIA.map((row, key) => ({ ...row, key })));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const updateCriterion = (key: number, change: Partial<CriterionRow>) =>
    setCriteria(criteria.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const addCriterion = () => {
    setCriteria([...criteria, { key: nextKey.current, wording: '', evidenceKind: 'tests-pass' }]);
    nextKey.current += 1;
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    setSaving(true);
    const fields: Record<string, string> = {};
    for (const field of FIELDS) {
      const value = (values[field.name] ?? '').trim();
      if (value !== '') fields[field.name] = value;
    }
    try {
      const created = await client.createJob({
        spec: { title: title.trim(), fields },
        // Each criterion takes evidence of the kind chosen here only; the server refuses a claim of any other kind.
        criteria: criteria.map((row) => ({ wording: row.wording.trim(), rule: { evidenceKind: row.evidenceKind, params: {} } })),
      });
      onCreated(created.jobId);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'The task was not saved. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="marrow-ui dc-new-task" aria-labelledby={`${formId}-title`}>
      <h2 id={`${formId}-title`}>Write a task</h2>
      <p>
        The checks run the commands you write here on this machine, in a fresh clone of the agent's committed work. Only the
        developer role can save a task.
      </p>
      <form onSubmit={submit} className="dc-form">
        <div className="marrow-field">
          <label htmlFor={`${formId}-name`}>Title</label>
          <input
            id={`${formId}-name`}
            className="dc-input--prose"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        {FIELDS.map((field) => {
          const id = `${formId}-${field.name}`;
          const props = {
            id,
            required: field.required === true,
            'aria-describedby': `${id}-hint`,
            value: values[field.name] ?? '',
            onChange: (e: { target: { value: string } }) => setValues({ ...values, [field.name]: e.target.value }),
          };
          return (
            <div className="marrow-field" key={field.name}>
              <label htmlFor={id}>{field.label}</label>
              {field.multiline === true ? <textarea rows={3} {...props} /> : <input {...props} spellCheck={false} />}
              <p id={`${id}-hint`} className="dc-hint">
                {field.hint}
              </p>
            </div>
          );
        })}
        <fieldset className="dc-criteria" aria-describedby={`${formId}-criteria-hint`}>
          <legend>Done criteria</legend>
          <p id={`${formId}-criteria-hint`} className="dc-hint">
            Choose what proves each criterion. The agent must claim it with that kind of evidence; the server refuses any other kind,
            so the agent cannot pick a weaker check.
          </p>
          {criteria.map((row, index) => {
            const id = `${formId}-criterion-${row.key}`;
            return (
              <div className="dc-criterion" key={row.key}>
                <div className="marrow-field">
                  <label htmlFor={`${id}-wording`}>Criterion {index + 1}</label>
                  <input
                    id={`${id}-wording`}
                    className="dc-input--prose"
                    required
                    value={row.wording}
                    onChange={(e) => updateCriterion(row.key, { wording: e.target.value })}
                  />
                </div>
                <div className="marrow-field">
                  <label htmlFor={`${id}-kind`}>Proved by</label>
                  <select
                    id={`${id}-kind`}
                    value={row.evidenceKind}
                    onChange={(e) => updateCriterion(row.key, { evidenceKind: e.target.value as EvidenceKind })}
                  >
                    {EVIDENCE_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {KIND_CHOICES[kind]}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="marrow-button dc-criterion__remove"
                  disabled={criteria.length === 1}
                  aria-label={`Remove criterion ${index + 1}`}
                  onClick={() => setCriteria(criteria.filter((other) => other.key !== row.key))}
                >
                  Remove
                </button>
              </div>
            );
          })}
          <button type="button" className="marrow-button dc-add" onClick={addCriterion}>
            Add a criterion
          </button>
        </fieldset>
        {problem !== null && (
          <p role="alert" className="dc-problem">
            {problem}
          </p>
        )}
        <button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save the task'}
        </button>
      </form>
    </section>
  );
}
