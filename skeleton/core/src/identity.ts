import type { ActingIdentity } from './types';

/**
 * Minimal structural view of an HTTP request as seen by core.
 * Core has no DOM or Node types, so `Request` is not available here.
 * Server implementations receive the real request; it satisfies this shape.
 */
export interface IdentityRequest {
  header(name: string): string | undefined;
}

/**
 * IdentityProvider is a function that extracts the acting identity from an HTTP request.
 * Defined in core so server and apps share the same type; implementations live in server.
 */
export type IdentityProvider = (request: IdentityRequest) => ActingIdentity;

/**
 * makeStaticIdentityProvider returns an IdentityProvider that always returns the same identity.
 * For use in tests and scripted demos only.
 */
export function makeStaticIdentityProvider(
  identity: string,
  role: string,
): IdentityProvider {
  return () => ({ identity, role });
}
