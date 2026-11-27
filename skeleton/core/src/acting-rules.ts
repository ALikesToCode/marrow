/**
 * Rules about who may act. The agent submits claims and evidence; only a person writes the done
 * contract or opens the gate.
 */

import type { ActingIdentity, AppDefinition, AppError } from './types';

/** Two identities name the same actor when they match once trimmed and lower-cased. */
export function sameIdentity(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Whether `identity` is the app's agent identity, compared trimmed and case-insensitively, so a
 * request cannot slip past the rule with " Agent " instead of "agent".
 */
export function isAgentIdentity(agentIdentity: string, identity: string): boolean {
  return agentIdentity.trim() !== '' && sameIdentity(agentIdentity, identity);
}

/**
 * Who may write or change the done contract: a person, never the agent, in a role the gate policy
 * lets review. The criteria are what the gate checks against, so whoever may not open the gate may
 * not move it either. Returns the refusal, or null when `author` may write.
 *
 * - blank identity → IDENTITY_MISSING
 * - the agent identity, trimmed and case-insensitive, in any role → AGENT_IDENTITY_NOT_PERMITTED
 * - a role outside `gatePolicy.allowedRoles` → ROLE_NOT_PERMITTED
 */
export function checkContractAuthor(appDef: AppDefinition, author: ActingIdentity): AppError | null {
  if (author.identity.trim() === '') {
    return { code: 'IDENTITY_MISSING', message: 'no acting identity was given; a person must write the done contract' };
  }
  if (isAgentIdentity(appDef.agentIdentity, author.identity)) {
    return {
      code: 'AGENT_IDENTITY_NOT_PERMITTED',
      message: `"${author.identity}" is the agent identity; the agent may submit claims but never writes or changes the done contract`,
    };
  }
  if (!appDef.gatePolicy.allowedRoles.includes(author.role)) {
    return {
      code: 'ROLE_NOT_PERMITTED',
      message: `the role "${author.role}" may not write or change the done contract; roles that may: ${appDef.gatePolicy.allowedRoles.join(', ')}`,
    };
  }
  return null;
}
