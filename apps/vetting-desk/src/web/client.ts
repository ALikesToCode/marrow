import { createActingAsStore, createApiClient } from '@marrow/ui';
import type { ActingIdentity } from '@marrow/ui';
import { AGENT_IDENTITY, OFFICER_ROLE } from '../app';

/** The people a demo can act as. A demo switcher, not a login: the server decides what each may do. */
export interface Persona {
  key: 'officer' | 'agent' | 'viewer';
  label: string;
  /** What this person can do, in one line. */
  can: string;
  acting: ActingIdentity;
}

export const PERSONAS: readonly Persona[] = [
  {
    key: 'officer',
    label: 'Programme officer',
    can: 'runs the agent, accepts or returns claims',
    acting: { identity: 'officer-1', role: OFFICER_ROLE },
  },
  {
    key: 'agent',
    label: 'Agent',
    can: 'makes claims, can never decide them',
    acting: { identity: AGENT_IDENTITY, role: 'agent' },
  },
  {
    key: 'viewer',
    label: 'Viewer',
    can: 'reads everything, decides nothing',
    acting: { identity: 'viewer-1', role: 'viewer' },
  },
];

const officer = PERSONAS[0]!;

/** One store for the whole page: the API client reads it on each request. */
export const actingAs = createActingAsStore({
  storageKey: 'vetting-desk.acting-as',
  defaultActingAs: officer.acting,
});

export const client = createApiClient({ baseUrl: '/api', getActingAs: actingAs.get });
