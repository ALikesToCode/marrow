import { useId } from 'react';
import { ACTING_AS_DISCLAIMER, useActingAs } from '@marrow/ui';
import type { ActingAsStore } from '@marrow/ui';
import { PERSONAS } from './client';

/** Switch between the officer, the agent and a viewer. Writes to the store the API client reads. */
export function PersonaBar({ store }: { store: ActingAsStore }) {
  const { actingAs, setActingAs } = useActingAs(store);
  const name = useId();
  const noteId = useId();
  return (
    <fieldset className="vd-personas" aria-describedby={noteId}>
      <legend>Act as</legend>
      <div className="vd-personas__options">
        {PERSONAS.map((persona) => {
          const checked = actingAs.identity === persona.acting.identity && actingAs.role === persona.acting.role;
          return (
            <label key={persona.key} className="vd-persona">
              <input
                type="radio"
                name={name}
                checked={checked}
                onChange={() => setActingAs(persona.acting)}
              />
              <span className="vd-persona__text">
                <strong className="vd-persona__label">{persona.label}</strong>{' '}
                <span className="vd-persona__can">{persona.can}</span>
              </span>
            </label>
          );
        })}
      </div>
      <p id={noteId} className="vd-personas__note">
        {ACTING_AS_DISCLAIMER}
      </p>
    </fieldset>
  );
}
