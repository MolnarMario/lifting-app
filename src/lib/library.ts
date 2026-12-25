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
