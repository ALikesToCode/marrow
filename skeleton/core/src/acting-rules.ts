/**
 * Rules about who may act. The agent submits claims and evidence; only a person writes the done
 * contract or opens the gate.
 */

import type { ActingIdentity, AppDefinition, AppError } from './types';
import { isBlank, withoutFormatCharacters } from './text';

/**
 * An identity in the form identities are compared in: without format characters such as the
 * zero-width space (see text.ts), trimmed and lower-cased. An identity that shows nothing becomes "".
 */
export function normaliseIdentity(identity: string): string {
  return withoutFormatCharacters(identity).trim().toLowerCase();
}

/** Two identities name the same actor when they are the same once normalised (`normaliseIdentity`). */
export function sameIdentity(a: string, b: string): boolean {
  return normaliseIdentity(a) === normaliseIdentity(b);
}

/**
 * Whether `identity` is the app's agent identity, compared as `sameIdentity` compares, so a
 * request cannot slip past the rule with " Agent " or a zero-width space instead of "agent".
 */
export function isAgentIdentity(agentIdentity: string, identity: string): boolean {
  return !isBlank(agentIdentity) && sameIdentity(agentIdentity, identity);
}

/**
 * Who may write or change the done contract: a person, never the agent, in a role the gate policy
 * lets review. The criteria are what the gate checks against, so whoever may not open the gate may
 * not move it either. Returns the refusal, or null when `author` may write.
 *
 * - blank identity, or one of only spaces and format characters → IDENTITY_MISSING
 * - the agent identity, compared as `sameIdentity` compares, in any role → AGENT_IDENTITY_NOT_PERMITTED
 * - a role outside `gatePolicy.allowedRoles` → ROLE_NOT_PERMITTED
 */
export function checkContractAuthor(appDef: AppDefinition, author: ActingIdentity): AppError | null {
  if (isBlank(author.identity)) {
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
