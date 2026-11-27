import type { AppError, Result, StorageAdapter } from '@marrow/core';

/** Meta key under which the server records the time of the last demo reset. */
export const LAST_RESET_AT_KEY = 'last_reset_at';

/**
 * Key-value records kept apart from the event log, in the `meta` table.
 *
 * Core's `StorageAdapter` has exactly four operations and none of them writes outside the event
 * log, so the reset audit record needs this separate capability. All three server adapters
 * implement it. `createApp` requires it only when demo reset is enabled.
 */
export interface MetaStore {
  setMeta(key: string, value: string): Promise<Result<void, AppError>>;
  getMeta(key: string): Promise<Result<string | null, AppError>>;
}

export function hasMetaStore(
  storage: StorageAdapter,
): storage is StorageAdapter & MetaStore {
  const candidate = storage as Partial<MetaStore>;
  return typeof candidate.setMeta === 'function' && typeof candidate.getMeta === 'function';
}
