import type { IdentityProvider } from '@marrow/core';
import { ACTING_IDENTITY_HEADER, ACTING_ROLE_HEADER } from '@marrow/server';
import { AGENT_IDENTITY } from './app';

export const AGENT_ROLE = 'agent';

/**
 * Who is acting, from the X-Acting-Identity and X-Acting-Role headers. This is a demo switcher,
 * not a security boundary: any caller can send any header.
 *
 * The skeleton itself refuses the agent's identity a verdict, a new job, a change of wording and a
 * demo reset, whatever role the request names. On top of that, this provider gives the agent's
 * identity the role "agent", whatever role the request names, so it never holds the officer role.
 */
export const vettingIdentityProvider: IdentityProvider = (request) => {
  const identity = (request.header(ACTING_IDENTITY_HEADER) ?? '').trim();
  const role = (request.header(ACTING_ROLE_HEADER) ?? '').trim();
  return { identity, role: identity.toLowerCase() === AGENT_IDENTITY ? AGENT_ROLE : role };
};
