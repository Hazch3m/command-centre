import { useSyncExternalStore } from "react";
import { backend } from "@backend";

/**
 * Cross-window "something changed" signal. Writers call `notifyChanged("tasks")`;
 * cards re-query when `useDataVersion("tasks")` ticks. Works across the
 * dashboard and the quick-add popup.
 *
 * The versions are shared: one listener for the whole app, and every component sees the same number for a
 * topic, so data loaded once (see useShared) serves them all.
 */
const EVENT = "data-changed";

export function notifyChanged(topic: string) {
  return backend.emit(EVENT, { topic });
}

const versions = new Map<string, number>();
let all = 0;
const subs = new Set<() => void>();
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  backend
    .listen(EVENT, (p) => {
      const t = (p as { topic?: string } | undefined)?.topic;
      if (!t) return;
      if (t === "*") all++;
      else versions.set(t, (versions.get(t) ?? 0) + 1);
      subs.forEach((f) => f());
    })
    .catch(() => {
      listening = false;
    });
}
const subscribe = (f: () => void) => {
  listen();
  subs.add(f);
  return () => subs.delete(f);
};

/** How many times `topic` has changed since the app started (the same for every component). */
export function dataVersion(topic: string): number {
  return (versions.get(topic) ?? 0) + all;
}

export function useDataVersion(topic: string): number {
  return useSyncExternalStore(subscribe, () => dataVersion(topic));
}
