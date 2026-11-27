import type { IdentityProvider } from '@marrow/core';
import { ACTING_IDENTITY_HEADER, ACTING_ROLE_HEADER } from '@marrow/server';
import { AGENT_IDENTITY } from './app';

export const AGENT_ROLE = 'agent';

/**
 * Who is acting, from the X-Acting-Identity and X-Acting-Role headers. This is a demo switcher,
 * not a security boundary: any caller can send any header.
 *
 * One rule on top of the skeleton's header provider: the agent's identity always acts with the
 * role "agent", whatever role the request names. Officers are the only role that may record a
 * verdict, so the agent can never decide a claim, its own or anyone else's.
 */
export const vettingIdentityProvider: IdentityProvider = (request) => {
  const identity = (request.header(ACTING_IDENTITY_HEADER) ?? '').trim();
  const role = (request.header(ACTING_ROLE_HEADER) ?? '').trim();
  return { identity, role: identity.toLowerCase() === AGENT_IDENTITY ? AGENT_ROLE : role };
};
