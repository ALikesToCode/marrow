import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbort } from '../api-client';
import type { FetchResult, FetchState } from '../types';

export interface PolledFetchOptions<T> {
  /** Time between the end of one fetch and the start of the next. */
  intervalMs: number;
  /** When true for the data, the state is `empty` instead of `ok`. */
  isEmpty?: (data: T) => boolean;
  /** When false for the data, polling pauses. `refetch` still works. */
  keepPolling?: (data: T) => boolean;
}

/**
 * Fetches with `load`, then again every `intervalMs`, and exposes the result
 * as a FetchState. A fetch never overlaps another: `refetch` cancels the one
 * in flight. A failed fetch keeps the last good data in `previous` and polling
 * goes on, so the screen recovers by itself when the server is back.
 *
 * `deps` restarts the fetching when they change, as with useEffect.
 */
export function usePolledFetch<T>(
  load: (signal: AbortSignal) => Promise<T>,
  { intervalMs, isEmpty, keepPolling }: PolledFetchOptions<T>,
  deps: readonly unknown[],
): FetchResult<T> {
  const [state, setState] = useState<FetchState<T>>({ status: 'loading' });
  const runRef = useRef<() => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    let disposed = false;
    let inFlight: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: { data: T; lastUpdatedAt: Date } | undefined;

    setState((prev) => (prev.status === 'loading' ? prev : { status: 'loading' }));

    const run = async (): Promise<void> => {
      if (disposed) return;
      clearTimeout(timer);
      inFlight?.abort();
      const own = new AbortController();
      inFlight = own;
      let poll = true;
      try {
        const data = await load(own.signal);
        if (disposed || own.signal.aborted) return;
        const lastUpdatedAt = new Date();
        if (isEmpty?.(data)) {
          last = undefined;
          setState({ status: 'empty', lastUpdatedAt });
        } else {
          last = { data, lastUpdatedAt };
          setState({ status: 'ok', data, lastUpdatedAt });
        }
        poll = keepPolling ? keepPolling(data) : true;
      } catch (error) {
        if (disposed || isAbort(error, own.signal)) return;
        const previous = last;
        setState({
          status: 'error',
          message: messageOf(error),
          retry: () => {
            if (!previous) setState({ status: 'loading' });
            void run();
          },
          ...(previous ? { previous } : {}),
        });
      } finally {
        if (!disposed && inFlight === own && poll) {
          timer = setTimeout(() => void run(), intervalMs);
        }
      }
    };

    runRef.current = run;
    void run();
    return () => {
      disposed = true;
      clearTimeout(timer);
      inFlight?.abort();
    };
    // `load` is not a dependency: the caller lists what it depends on in `deps`.
  }, [...deps, intervalMs]);

  const refetch = useCallback(() => runRef.current(), []);
  return { ...state, refetch };
}

/** The data a screen should show for a state, including the last good data after an error. */
export function shownData<T>(
  state: FetchState<T>,
): { data: T; lastUpdatedAt: Date } | undefined {
  if (state.status === 'ok') return { data: state.data, lastUpdatedAt: state.lastUpdatedAt };
  if (state.status === 'error') return state.previous;
  return undefined;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong while loading. Try again.';
}

/** When the shown data was fetched, for the "Last updated" line. */
export function lastUpdatedOf<T>(state: FetchState<T>): Date | undefined {
  if (state.status === 'ok' || state.status === 'empty') return state.lastUpdatedAt;
  if (state.status === 'error') return state.previous?.lastUpdatedAt;
  return undefined;
}
