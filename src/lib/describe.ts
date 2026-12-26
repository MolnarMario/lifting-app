import { formatDateShort } from "./format.ts";
import { isObject } from "./normalize.ts";
import type { Path } from "./merge.ts";

/** Plain-language names for records and the parts of them, for messages about saving. */

const DOC_NAMES: Record<string, string> = {
  goals: "Food goals",
  foods: "Pantry",
  removedFoods: "Hidden foods",
  exercises: "Your exercises",
  removedExercises: "Hidden exercises",
  maxes: "One-rep maxes",
};

const FIELD_NAMES: Record<string, string> = {
  sets: "a set",
  entries: "a food entry",
  notes: "the notes",
  sessionStart: "the start time",
  sessionEnd: "the end time",
  manualDurationMin: "the duration",
  rating: "the session rating",
  readiness: "readiness",
  bw: "bodyweight",
  water: "water",
  cans: "cans",
};

export function describeRecord(id: string): string {
  const slash = id.indexOf("/");
  const kind = id.slice(0, slash);
  const key = id.slice(slash + 1);
  if (kind === "workout") return `Workout on ${formatDateShort(key, true)}`;
  if (kind === "food") return `Food on ${formatDateShort(key, true)}`;
  return DOC_NAMES[key] ?? key;
}

export function describeChange(recordId: string, path: Path, value?: unknown): string {
  const record = describeRecord(recordId);
  if (path.length === 0) return record;
  if (isObject(value) && typeof value.name === "string") return `${record}: ${value.name}`;
  return `${record}: ${FIELD_NAMES[path[0]] ?? path[path.length - 1]}`;
}
