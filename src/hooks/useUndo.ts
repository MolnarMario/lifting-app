import { useCallback, useState } from "react";

export interface Undo {
  /** What was removed, e.g. "Squat set removed". */
  label: string;
  run: () => void;
}

/** Remembers how to reverse the last removal. A new one replaces it. */
export function useUndo() {
  const [undo, setUndo] = useState<Undo | null>(null);
  const dismiss = useCallback(() => setUndo(null), []);
  return { undo, offerUndo: setUndo, dismissUndo: dismiss };
}

/** Puts an item back where it was, unless something with its id is already there. */
export function putBack<T extends { id: string }>(list: T[], item: T, index: number): T[] {
  if (list.some((other) => other.id === item.id)) return list;
  return [...list.slice(0, index), item, ...list.slice(index)];
}
