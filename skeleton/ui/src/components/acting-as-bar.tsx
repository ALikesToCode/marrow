import { useId } from 'react';
import { fill } from '../format';
import { useActingAs, type ActingAsStore } from '../hooks/use-acting-as';
import { useLabels } from '../hooks/use-labels';

/** Shown under the switcher in every app. Not a label, so an app cannot remove it. */
export const ACTING_AS_DISCLAIMER =
  'This switcher is for demo purposes only. It is not an authentication control.';

export interface ActingAsBarProps {
  store: ActingAsStore;
  /** Roles offered in the select, usually `appDef.gatePolicy.allowedRoles`. */
  allowedRoles: readonly string[];
}

/** Shows who requests are sent as, and lets the person change it. */
export function ActingAsBar({ store, allowedRoles }: ActingAsBarProps) {
  const labels = useLabels();
  const { actingAs, setActingAs } = useActingAs(store);
  const identityId = useId();
  const roleId = useId();
  const noteId = useId();
  const roleListed = allowedRoles.includes(actingAs.role);

  return (
    <fieldset className="marrow-ui marrow-acting-as" aria-describedby={noteId}>
      <legend>{labels.actingAsLegend}</legend>
      <p className="marrow-acting-as__current">
        {fill(labels.actingAsCurrent, {
          identity: actingAs.identity.trim() || labels.actingAsNoIdentity,
          role: actingAs.role || labels.actingAsNoIdentity,
        })}
      </p>
      <div className="marrow-acting-as__fields">
        <div className="marrow-field">
          <label htmlFor={identityId}>{labels.identityFieldLabel}</label>
          <input
            id={identityId}
            type="text"
            value={actingAs.identity}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setActingAs({ ...actingAs, identity: event.target.value })}
          />
        </div>
        <div className="marrow-field">
          <label htmlFor={roleId}>{labels.roleFieldLabel}</label>
          <select
            id={roleId}
            value={actingAs.role}
            onChange={(event) => setActingAs({ ...actingAs, role: event.target.value })}
          >
            {!roleListed && (
              <option value={actingAs.role}>
                {fill(labels.roleNotAllowed, { role: actingAs.role || labels.actingAsNoIdentity })}
              </option>
            )}
            {allowedRoles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p id={noteId} className="marrow-acting-as__note">
        {ACTING_AS_DISCLAIMER}
      </p>
    </fieldset>
  );
}
