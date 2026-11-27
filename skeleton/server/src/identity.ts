import type { IdentityProvider } from '@marrow/core';

export { makeStaticIdentityProvider } from '@marrow/core';
export type { IdentityProvider, IdentityRequest } from '@marrow/core';

export const ACTING_IDENTITY_HEADER = 'X-Acting-Identity';
export const ACTING_ROLE_HEADER = 'X-Acting-Role';

/**
 * Demo identity provider. Reads the acting identity from the `X-Acting-Identity` header and the
 * role from the `X-Acting-Role` header, and falls back to the defaults when a header is absent or
 * blank.
 *
 * This is NOT a security boundary. Any caller can send any header value and the server will use
 * it without verification. It exists so a demo can switch between people without a login flow.
 * The server uses the result only to enforce the gate policy and to record who acted.
 * Apps that need real authentication supply their own `IdentityProvider`.
 */
export function makeHeaderIdentityProvider(
  defaultIdentity = '',
  defaultRole = '',
): IdentityProvider {
  return (request) => ({
    identity: sent(request.header(ACTING_IDENTITY_HEADER)) ?? defaultIdentity,
    role: sent(request.header(ACTING_ROLE_HEADER)) ?? defaultRole,
  });
}

/** A header's value, or undefined when it is absent or blank (as the client sends it on a write with no identity chosen). */
function sent(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value;
}
