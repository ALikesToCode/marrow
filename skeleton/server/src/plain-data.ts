/**
 * Helpers for passing plain data to app code (checks, agent runners) without letting that code
 * change what the server stores.
 */

/** Deep copy through JSON, which is also the form every adapter stores. */
export function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Freeze a value and everything reachable from it. Returns the same value. */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** A frozen deep copy: the form in which app code receives server state. */
export function readOnlyCopy<T>(value: T): T {
  return deepFreeze(jsonClone(value));
}

/** Text for a thrown value, for error messages and check reasons. */
export function describeThrown(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message || thrown.name;
  if (typeof thrown === 'string') return thrown;
  try {
    return JSON.stringify(thrown) ?? String(thrown);
  } catch {
    return String(thrown);
  }
}
