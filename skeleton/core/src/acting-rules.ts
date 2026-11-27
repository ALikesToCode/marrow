/**
 * Rules about who may act. The agent submits claims and evidence; only a person opens the gate.
 */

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
