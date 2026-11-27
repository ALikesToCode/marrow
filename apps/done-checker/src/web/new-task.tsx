import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '@marrow/ui';
import type { ApiClient } from '@marrow/ui';

const DEFAULT_CRITERIA = [
  'The tests pass.',
  'The build passes.',
  'The change touches every file the task names, and the agent lists exactly the files it changed.',
].join('\n');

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
  const [criteria, setCriteria] = useState(DEFAULT_CRITERIA);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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
        criteria: criteria.split('\n').map((line) => line.trim()).filter((line) => line !== ''),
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
          <input id={`${formId}-name`} required value={title} onChange={(e) => setTitle(e.target.value)} />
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
        <div className="marrow-field">
          <label htmlFor={`${formId}-criteria`}>Done criteria, one per line</label>
          <textarea id={`${formId}-criteria`} rows={4} required value={criteria} onChange={(e) => setCriteria(e.target.value)} />
        </div>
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
