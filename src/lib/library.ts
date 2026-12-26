import { DEFAULT_EXERCISES } from "../data/exercises.ts";
import { slugify, uid } from "./format.ts";
import type { DayLog, Exercise, SetEntry } from "./types.ts";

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
 * An id for a new exercise: the name, to stay readable, and a suffix, since
 * another tab or device may be adding a different exercise whose name shortens
 * to the same thing. It is checked against the ids on logged sets too, as
 * earlier versions deleted definitions outright and a new exercise must not
 * pick up a deleted one's history.
 */
export function newExerciseId(name: string, custom: Exercise[], days: Record<string, DayLog>): string {
  const taken = new Set(custom.map((e) => e.id));
  for (const day of Object.values(days)) for (const set of day.sets) taken.add(set.exerciseId);

  const fresh = () => ["cx", slugify(name), uid().slice(0, 6)].filter((part) => part !== "").join("-");
  let id = fresh();
  while (taken.has(id)) id = fresh();
  return id;
}

/** The definition behind a logged set, or a stand-in when an earlier version deleted it. */
export function exerciseOf(id: string, catalog: Exercise[]): Exercise {
  return catalog.find((e) => e.id === id) ?? { id, name: "Unknown exercise", group: "Other" };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Records arriving from elsewhere, rewritten so every set stays with its own
 * exercise. The name decides which that is: one id can stand for two exercises
 * (earlier versions made ids from names, and "RDL" and "R.D.L." shorten alike),
 * and one exercise can have two ids when it was added on two devices. `logged`
 * is every set already here.
 */
export function separateExercises(
  records: Map<string, unknown>,
  here: Exercise[],
  logged: SetEntry[] = [],
): Map<string, unknown> {
  const arriving = (records.get("doc/exercises") ?? []) as Exercise[];
  const taken = new Set([...[...here, ...arriving].map((e) => e.id), ...logged.map((s) => s.exerciseId)]);

  // Sets can be here without their exercise: earlier versions deleted those, and
  // they can be cleared. One arriving under the same id is only known to be
  // theirs if some of the very same sets arrive with it.
  const arrivingSets = new Map<string, string>();
  for (const [id, value] of records) {
    if (id.startsWith("workout/")) for (const s of (value as DayLog).sets) arrivingSets.set(s.id, s.exerciseId);
  }
  const strangers = new Set(logged.map((s) => s.exerciseId));
  for (const e of here) strangers.delete(e.id);
  for (const s of logged) if (arrivingSets.get(s.id) === s.exerciseId) strangers.delete(s.exerciseId);

  const renamed = new Map<string, string>();
  for (const exercise of arriving) {
    const holder = here.find((e) => e.id === exercise.id);
    if (holder && sameName(holder.name, exercise.name)) continue;
    let id = here.find((e) => sameName(e.name, exercise.name))?.id;
    if (id === undefined && !holder && !strangers.has(exercise.id)) continue;
    while (id === undefined) {
      const free = `${exercise.id}-${uid().slice(0, 6)}`;
      if (!taken.has(free)) id = free;
    }
    taken.add(id);
    renamed.set(exercise.id, id);
  }
  // The other way round: arriving sets whose exercise was deleted there, under an
  // id that means something else here.
  const known = new Set([...DEFAULT_EXERCISES, ...arriving].map((e) => e.id));
  const homes = new Map(logged.map((s) => [s.id, s.exerciseId]));
  for (const [setId, id] of arrivingSets) {
    if (known.has(id) || renamed.has(id) || !here.some((e) => e.id === id)) continue;
    const home = homes.get(setId);
    if (home !== undefined) renamed.set(id, home);
  }
  for (const id of new Set(arrivingSets.values())) {
    if (known.has(id) || renamed.has(id) || !here.some((e) => e.id === id)) continue;
    renamed.set(id, `${id}-${uid().slice(0, 6)}`);
  }

  // Older sets do not say whether they count reps or seconds; their own
  // exercise does. Where the one they join says otherwise, it is written down.
  const measures = new Map<string, "reps" | "seconds">();
  for (const exercise of arriving) {
    const joins = here.find((e) => e.id === (renamed.get(exercise.id) ?? exercise.id));
    if (joins && (joins.timed ?? false) !== (exercise.timed ?? false)) {
      measures.set(exercise.id, exercise.timed ? "seconds" : "reps");
    }
  }
  if (renamed.size === 0 && measures.size === 0) return records;

  const rewrite = (s: SetEntry): SetEntry => {
    const measure = s.measure ?? measures.get(s.exerciseId);
    return { ...s, exerciseId: renamed.get(s.exerciseId) ?? s.exerciseId, ...(measure ? { measure } : {}) };
  };
  const out = new Map(records);
  const exercises = arriving.map((e) => ({ ...e, id: renamed.get(e.id) ?? e.id }));
  if (exercises.length > 0) out.set("doc/exercises", exercises.filter((e, i) => exercises.findIndex((other) => other.id === e.id) === i));
  for (const [id, value] of records) {
    if (!id.startsWith("workout/")) continue;
    const day = value as DayLog;
    out.set(id, { ...day, sets: day.sets.map(rewrite) });
  }
  return out;
}
