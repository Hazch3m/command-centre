import { useEffect, useState } from "react";

/*
 * Data that many components read (the plan, your runs, fitness inputs): loaded once per key and shared, so ten
 * cards showing the plan cause one read, not ten, and a card that mounts later gets the data straight away
 * instead of an empty first frame. When the key changes the old data stays on screen until the new arrives.
 */

interface Entry {
  p: Promise<unknown>;
  v?: unknown;
  done: boolean;
  error?: string;
}
const cache = new Map<string, Entry>();
const LIMIT = 60;

/** Load once per key (concurrent callers share the promise). */
export function shared<T>(key: string, load: () => Promise<T>): Promise<T> {
  let e = cache.get(key);
  if (!e) {
    const entry: Entry = { done: false, p: Promise.resolve() };
    entry.p = load().then(
      (v) => {
        entry.v = v;
        entry.done = true;
        return v;
      },
      (err) => {
        cache.delete(key);
        throw err;
      },
    );
    cache.set(key, entry);
    e = entry;
    if (cache.size > LIMIT) cache.delete(cache.keys().next().value!);
  }
  return e.p as Promise<T>;
}

/** What's already loaded for a key, if anything. */
export function peekShared<T>(key: string): T | undefined {
  const e = cache.get(key);
  return e?.done ? (e.v as T) : undefined;
}

/** Forget everything starting with `prefix` (after a write that the key doesn't capture). */
export function dropShared(prefix: string) {
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
}

type State<T> = { key: string; data: T | undefined; error: string | null };

export function useShared<T>(key: string, load: () => Promise<T>): { data: T | undefined; error: string | null; loading: boolean } {
  const [state, setState] = useState<State<T>>(() => ({ key, data: peekShared<T>(key), error: null }));
  useEffect(() => {
    const now = peekShared<T>(key);
    if (now !== undefined) {
      setState((s: State<T>) => (s.key === key && s.data === now ? s : { key, data: now, error: null }));
      return;
    }
    let live = true;
    shared(key, load).then(
      (data) => live && setState({ key, data, error: null }),
      (e) => live && setState((s: State<T>) => ({ key, data: s.data, error: String((e as Error)?.message ?? e) })),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // While a new key loads, the old data stays.
  const cached = peekShared<T>(key);
  return { data: cached ?? state.data, error: state.error, loading: state.key !== key || (cached === undefined && state.data === undefined) };
}
