import { useCallback } from "react";
import { useRecords } from "./useRecords";
import { appStore } from "../lib/appStore";
import { emptyDay } from "../lib/types";
import type { DayLog } from "../lib/types";

export type DayMap = Record<string, DayLog>;

function updateDay(key: string, patch: (day: DayLog) => DayLog) {
  appStore().update(`workout/${key}`, patch);
}

export function useDays() {
  const days = useRecords("workout");
  const getDay = useCallback((key: string): DayLog => days[key] ?? emptyDay(), [days]);
  return { days, getDay, updateDay };
}
