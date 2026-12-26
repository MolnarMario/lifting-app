import { useRecords } from "./useRecords";
import { appStore } from "../lib/appStore";
import type { Maxes } from "../lib/types";

function setMaxes(patch: Partial<Maxes>) {
  appStore().update<Maxes>("doc/maxes", (maxes) => ({ ...maxes, ...patch }));
}

export function useMaxes() {
  return [useRecords("doc").maxes, setMaxes] as const;
}
