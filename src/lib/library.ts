import { DEFAULT_EXERCISES } from "../data/exercises.ts";
import { slugify, uid } from "./format.ts";
import type { DayLog, Exercise } from "./types.ts";

export interface Library {
  /** What the pickers offer. */
  active: Exercise[];
  /** Every definition there is. Anything reading old sets has to use this one. */
  catalog: Exercise[];
  /** Removed, and restorable: built-ins the user hid and their own archived ones. */
  removed: Exercise[];
}

export function buildLibrary(custom: Exercise[], hiddenIds: string[]): Library {
  const hidden = new Set(hiddenIds);
  const catalog = [...DEFAULT_EXERCISES, ...custom];
  const isRemoved = (e: Exercise) => (e.isCustom ? e.archived === true : hidden.has(e.id));
  return { active: catalog.filter((e) => !isRemoved(e)), catalog, removed: catalog.filter(isRemoved) };
}

/**
 * An id for a new exercise: the name's slug, so it stays readable, or the slug
 * with a suffix if anything has ever used it. That includes ids found only on
 * logged sets, since earlier versions deleted definitions outright and a new
 * exercise must not pick up a deleted one's history.
 */
export function newExerciseId(name: string, custom: Exercise[], days: Record<string, DayLog>): string {
  const slug = slugify(name);
  const taken = new Set(custom.map((e) => e.id));
  for (const day of Object.values(days)) for (const set of day.sets) taken.add(set.exerciseId);

  let id = "cx-" + (slug === "" ? uid() : slug);
  while (taken.has(id)) id = `cx-${slug}-${uid().slice(0, 4)}`;
  return id;
}

/** The definition behind a logged set, or a stand-in when an earlier version deleted it. */
export function exerciseOf(id: string, catalog: Exercise[]): Exercise {
  return catalog.find((e) => e.id === id) ?? { id, name: "Unknown exercise", group: "Other" };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Ids come from names, so two devices can give one id to two different
 * exercises ("RDL" and "R.D.L."). Records arriving from elsewhere are rewritten
 * so that each keeps its own sets. Doing it again finds the exercise that was
 * added the first time.
 */
export function separateExercises(records: Map<string, unknown>, here: Exercise[]): Map<string, unknown> {
  const arriving = (records.get("doc/exercises") ?? []) as Exercise[];
  const taken = new Set([...here, ...arriving].map((e) => e.id));
  const renamed = new Map<string, string>();
  for (const exercise of arriving) {
    const holder = here.find((e) => e.id === exercise.id);
    if (!holder || sameName(holder.name, exercise.name)) continue;
    let id = here.find((e) => sameName(e.name, exercise.name))?.id;
    while (id === undefined) {
      const free = `${exercise.id}-${uid().slice(0, 4)}`;
      if (!taken.has(free)) id = free;
    }
    renamed.set(exercise.id, id);
  }
  if (renamed.size === 0) return records;

  const out = new Map(records);
  out.set("doc/exercises", arriving.map((e) => ({ ...e, id: renamed.get(e.id) ?? e.id })));
  for (const [id, value] of records) {
    if (!id.startsWith("workout/")) continue;
    const day = value as DayLog;
    out.set(id, { ...day, sets: day.sets.map((s) => ({ ...s, exerciseId: renamed.get(s.exerciseId) ?? s.exerciseId })) });
  }
  return out;
}
