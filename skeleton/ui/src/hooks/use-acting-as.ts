import { useCallback, useSyncExternalStore } from 'react';
import type { ActingIdentity } from '../types';

/**
 * Holds who the person is acting as. One store is shared by the API client
 * (which sends it in request headers) and every ActingAsBar, so a change in
 * the bar applies to the next request without a page reload.
 *
 * This is a demo switcher, not authentication. The server decides what an
 * identity may do.
 */
export interface ActingAsStore {
  get(): ActingIdentity;
  set(next: ActingIdentity): void;
  subscribe(listener: () => void): () => void;
}

export interface ActingAsStoreOptions {
  /** Used until the person picks an identity, and when storage holds nothing usable. */
  defaultActingAs: ActingIdentity;
  /** localStorage key. Give each app its own if they share an origin. */
  storageKey?: string;
  /** Where to persist the choice. Defaults to localStorage; null keeps it in memory only. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export const DEFAULT_ACTING_AS_STORAGE_KEY = 'marrow.acting-as';

export function createActingAsStore(options: ActingAsStoreOptions): ActingAsStore {
  const key = options.storageKey ?? DEFAULT_ACTING_AS_STORAGE_KEY;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const listeners = new Set<() => void>();
  let current: ActingIdentity = read(storage, key) ?? { ...options.defaultActingAs };

  return {
    get: () => current,
    set(next) {
      if (next.identity === current.identity && next.role === current.role) return;
      current = { identity: next.identity, role: next.role };
      try {
        storage?.setItem(key, JSON.stringify(current));
      } catch {
        // Storage can be full or blocked; the choice still holds for this page.
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The current acting identity from a store, and a setter for it. */
export function useActingAs(store: ActingAsStore): {
  actingAs: ActingIdentity;
  setActingAs: (next: ActingIdentity) => void;
} {
  const actingAs = useSyncExternalStore(store.subscribe, store.get, store.get);
  const setActingAs = useCallback((next: ActingIdentity) => store.set(next), [store]);
  return { actingAs, setActingAs };
}

function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function read(
  storage: Pick<Storage, 'getItem'> | null,
  key: string,
): ActingIdentity | undefined {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as ActingIdentity).identity === 'string' &&
      typeof (value as ActingIdentity).role === 'string'
    ) {
      return { identity: (value as ActingIdentity).identity, role: (value as ActingIdentity).role };
    }
  } catch {
    // Unreadable storage falls back to the default.
  }
  return undefined;
}
