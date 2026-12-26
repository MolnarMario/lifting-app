import { useCallback, useSyncExternalStore } from "react";

/**
 * Small preferences: the unit, which range a chart shows. The log itself lives
 * in the record store (src/lib/records.ts).
 *
 * Reading and writing fail separately. A full disk refuses writes while
 * everything on it is still readable, so a failed write only means the choice
 * lasts for this visit; `memory` holds it until then.
 */
const memory = new Map<string, string>();

function read(key: string): string | null {
  const unsaved = memory.get(key);
  if (unsaved !== undefined) return unsaved;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, raw: string) {
  try {
    window.localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    memory.set(key, raw);
  }
}

/**
 * Turns whatever JSON is stored under a key into a value of the right shape.
 * Saved data is trusted about as far as a text file: an older build, a hand
 * edit or a stray `null` must not reach a component, or a setter's `prev`.
 */
export type Normalize<T> = (raw: unknown) => T;

interface Store {
  value: unknown;
  listeners: Set<() => void>;
  /** Kept so a change from another tab can be parsed the same way. */
  parse: (raw: string | null) => unknown;
}

/**
 * One store per key, shared by every hook instance. Without this, two components
 * reading the same key hold separate copies and silently diverge the moment one
 * of them writes.
 */
const stores = new Map<string, Store>();

function getStore<T>(key: string, initial: T, normalize?: Normalize<T>): Store {
  const existing = stores.get(key);
  if (existing) return existing;

  const parse = (raw: string | null): T => {
    if (raw === null) return initial;
    try {
      const value: unknown = JSON.parse(raw);
      return normalize ? normalize(value) : (value as T);
    } catch {
      return initial;
    }
  };

  const store: Store = { value: parse(read(key)), listeners: new Set(), parse };
  stores.set(key, store);
  return store;
}

/**
 * Another tab changed a preference. A null key means it cleared everything.
 */
window.addEventListener("storage", (event) => {
  if (event.storageArea !== null && event.storageArea !== window.localStorage) return;

  const targets = event.key === null ? [...stores.entries()] : [[event.key, stores.get(event.key)] as const];
  for (const [key, store] of targets) {
    if (!store) continue;
    memory.delete(key);
    const raw = event.key === null ? read(key) : event.newValue;
    store.value = store.parse(raw);
    store.listeners.forEach((fn) => fn());
  }
});

export function useLocalStorage<T>(key: string, initial: T, normalize?: Normalize<T>) {
  const store = getStore(key, initial, normalize);

  const value = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        store.listeners.add(onChange);
        return () => {
          store.listeners.delete(onChange);
        };
      },
      [store],
    ),
    () => store.value as T,
  );

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved =
        typeof next === "function" ? (next as (prev: T) => T)(store.value as T) : next;
      if (Object.is(resolved, store.value)) return;

      store.value = resolved;
      write(key, JSON.stringify(resolved));
      store.listeners.forEach((fn) => fn());
    },
    [key, store],
  );

  return [value, setValue] as const;
}
