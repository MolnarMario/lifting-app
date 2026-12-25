import { useCallback, useSyncExternalStore } from "react";
import { appStore } from "../lib/appStore";
import type { Kind, StoreStatus, Views } from "../lib/records";

/** Every record of one kind. Re-renders only when that kind changes. */
export function useRecords<K extends Kind>(kind: K): Views[K] {
  const store = appStore();
  return useSyncExternalStore(
    useCallback((onChange: () => void) => store.subscribe(kind, onChange), [store, kind]),
    () => store.view(kind),
  );
}

export function useStoreStatus(): StoreStatus {
  const store = appStore();
  return useSyncExternalStore(
    useCallback((onChange: () => void) => store.subscribe("status", onChange), [store]),
    () => store.getStatus(),
  );
}
