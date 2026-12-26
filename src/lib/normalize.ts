import { emptyDay, emptyReadiness, READINESS_KEYS } from "./types.ts";
import type { DayLog, Exercise, IntensityType, Maxes, Readiness, SetEntry } from "./types.ts";
import { baseUnitFor, emptyFoodDay, emptyGoals } from "./food.ts";
import type { Food, FoodDay, FoodEntry, FoodGoals } from "./food.ts";

/**
 * Saved data is trusted about as far as a text file. Every record passes
 * through here on its way in, so an older build, a hand edit or a stray null
 * can't reach a component. Where something has to be dropped, `intact` says so
 * and the store keeps the original before writing over it.
 */

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const numberOr = (v: unknown, fallback: number) => (finite(v) ? v : fallback);

/**
 * Merging matches entries by id, so within one list every id has to exist, be
 * unique, and come out the same each time the record is read.
 */
export function withStableIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.map((item, i) => {
    let id = item.id === "" ? `noid-${i}` : item.id;
    while (seen.has(id)) id = `${id}~${i}`;
    seen.add(id);
    return id === item.id ? item : { ...item, id };
  });
}

const INTENSITY: IntensityType[] = ["rpe", "pct", "none"];

/**
 * A set needs an exercise to belong to; anything else is defaulted rather than
 * dropped, so one bad field cannot cost the user the set.
 */
function normalizeSet(raw: unknown): SetEntry | null {
  if (!isObject(raw) || typeof raw.exerciseId !== "string") return null;
  const { measure, stance, beltless, straps, kneeGear, ...s } = raw as Partial<SetEntry>;
  return {
    ...s,
    id: typeof s.id === "string" ? s.id : "",
    groupId: typeof s.groupId === "string" ? s.groupId : "",
    exerciseId: raw.exerciseId,
    weight: numberOr(s.weight, 0),
    reps: numberOr(s.reps, 0),
    intensityType: INTENSITY.includes(s.intensityType as IntensityType) ? (s.intensityType as IntensityType) : "none",
    intensityValue: finite(s.intensityValue) ? s.intensityValue : null,
    ...(measure === "reps" || measure === "seconds" ? { measure } : {}),
    ...(stance === "conventional" || stance === "sumo" ? { stance } : {}),
    ...(typeof beltless === "boolean" ? { beltless } : {}),
    ...(typeof straps === "boolean" ? { straps } : {}),
    ...(typeof kneeGear === "string" ? { kneeGear } : {}),
  };
}

export function normalizeDay(raw: unknown): DayLog {
  const d = (isObject(raw) ? raw : {}) as Partial<DayLog>;
  const readiness = { ...emptyReadiness(), ...(isObject(d.readiness) ? d.readiness : {}) } as Readiness;
  for (const key of READINESS_KEYS) readiness[key] = numberOr(readiness[key], 0);

  return {
    sets: Array.isArray(d.sets)
      ? withStableIds(d.sets.map(normalizeSet).filter((s): s is SetEntry => s !== null))
      : [],
    readinessOn: d.readinessOn === true,
    readiness,
    notesOn: d.notesOn === true,
    notes: typeof d.notes === "string" ? d.notes : "",
    sessionStart: typeof d.sessionStart === "string" ? d.sessionStart : "",
    sessionEnd: typeof d.sessionEnd === "string" ? d.sessionEnd : "",
    manualDurationMin: finite(d.manualDurationMin) ? d.manualDurationMin : null,
    rating: numberOr(d.rating, 0),
  };
}

/** An entry with no usable quantity cannot be totalled; its macros default to 0. */
function normalizeEntry(raw: unknown): FoodEntry | null {
  if (!isObject(raw) || !finite(raw.qty)) return null;
  const e = raw as Partial<FoodEntry>;
  const type = e.type === "liquid" ? "liquid" : "solid";
  return {
    id: typeof e.id === "string" ? e.id : "",
    foodId: typeof e.foodId === "string" ? e.foodId : "",
    name: typeof e.name === "string" ? e.name : "Food",
    type,
    qty: raw.qty,
    unit: e.unit === "g" || e.unit === "ml" || e.unit === "oz" || e.unit === "floz" ? e.unit : baseUnitFor(type),
    kcal: numberOr(e.kcal, 0),
    fat: numberOr(e.fat, 0),
    carbs: numberOr(e.carbs, 0),
    fiber: numberOr(e.fiber, 0),
    protein: numberOr(e.protein, 0),
  };
}

export function normalizeFoodDay(raw: unknown): FoodDay {
  const d = (isObject(raw) ? raw : {}) as Partial<FoodDay>;
  return {
    entries: Array.isArray(d.entries)
      ? withStableIds(d.entries.map(normalizeEntry).filter((e): e is FoodEntry => e !== null))
      : [],
    water: numberOr(d.water, 0),
    bw: finite(d.bw) ? d.bw : null,
    cans: numberOr(d.cans, 0),
  };
}

function normalizeFood(raw: unknown): Food | null {
  if (!isObject(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const f = raw as Partial<Food>;
  return {
    id: raw.id,
    name: raw.name,
    cat: typeof f.cat === "string" ? f.cat : "Other",
    type: f.type === "liquid" ? "liquid" : "solid",
    kcal: numberOr(f.kcal, 0),
    fat: numberOr(f.fat, 0),
    carbs: numberOr(f.carbs, 0),
    fiber: numberOr(f.fiber, 0),
    protein: numberOr(f.protein, 0),
  };
}

export function normalizeFoods(raw: unknown): Food[] {
  if (!Array.isArray(raw)) return [];
  return withStableIds(raw.map(normalizeFood).filter((f): f is Food => f !== null));
}

export function normalizeGoals(raw: unknown): FoodGoals {
  const goals = emptyGoals();
  if (!isObject(raw)) return goals;
  for (const key of Object.keys(goals) as (keyof FoodGoals)[]) {
    const v = raw[key];
    goals[key] = finite(v) ? v : null;
  }
  return goals;
}

/** Only entries with an id and a name are exercises; anything else is dropped. */
function isExercise(raw: unknown): raw is Exercise {
  return isObject(raw) && typeof raw.id === "string" && typeof raw.name === "string";
}

export function normalizeExercises(raw: unknown): Exercise[] {
  if (!Array.isArray(raw)) return [];
  return withStableIds(
    raw.filter(isExercise).map((e) => ({
      ...e,
      group: typeof e.group === "string" ? e.group : "Other",
      isCustom: true,
    })),
  );
}

export function normalizeIds(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string"))] : [];
}

export function normalizeMaxes(raw: unknown): Maxes {
  const m = isObject(raw) ? raw : {};
  const kg = (v: unknown) => (finite(v) && v > 0 ? v : null);
  return { squat: kg(m.squat), bench: kg(m.bench), deadlift: kg(m.deadlift) };
}

// --- record kinds ------------------------------------------------------------

/** What each kind of record holds, and how it is read back. */
export interface Codec {
  empty: () => unknown;
  normalize: (raw: unknown) => unknown;
  /** False when normalising would throw part of the saved value away. */
  intact: (raw: unknown) => boolean;
}

/** Set fields that normalising leaves out altogether when they make no sense. */
const OPTIONAL = ["measure", "stance", "beltless", "straps", "kneeGear"];

/**
 * True when `out`, the normalised `raw`, still says everything `raw` did. Blank
 * values say nothing, fields this version does not know are not its to judge,
 * and ids may have been made unique.
 */
function keeps(raw: unknown, out: unknown): boolean {
  if (raw === undefined || raw === null || raw === "" || raw === 0 || raw === false) return true;
  if (Array.isArray(out)) return Array.isArray(raw) && raw.length === out.length && raw.every((item, i) => keeps(item, out[i]));
  if (isObject(out)) {
    return (
      isObject(raw) &&
      [...Object.keys(out), ...OPTIONAL].every((key) => (key === "id" && typeof raw.id === "string") || keeps(raw[key], out[key]))
    );
  }
  return Object.is(raw, out);
}

function codec<T>(empty: () => T, normalize: (raw: unknown) => T, shape: (raw: unknown) => boolean) {
  return { empty, normalize, intact: (raw: unknown) => shape(raw) && keeps(raw, normalize(raw)) };
}

const isIdList = (raw: unknown) => Array.isArray(raw) && raw.every((x) => typeof x === "string");
const ids = { empty: (): string[] => [], normalize: normalizeIds, intact: isIdList };

const WORKOUT: Codec = codec(emptyDay, normalizeDay, (raw) => isObject(raw) && Array.isArray(raw.sets));
const FOOD_DAY: Codec = codec(emptyFoodDay, normalizeFoodDay, (raw) => isObject(raw) && Array.isArray(raw.entries));

export const DOCS = {
  goals: codec(emptyGoals, normalizeGoals, isObject),
  foods: codec((): Food[] => [], normalizeFoods, Array.isArray),
  removedFoods: ids,
  exercises: codec((): Exercise[] => [], normalizeExercises, Array.isArray),
  removedExercises: ids,
  maxes: codec(() => normalizeMaxes(null), normalizeMaxes, isObject),
} satisfies Record<string, Codec>;

export type DocKey = keyof typeof DOCS;

export interface DocTypes {
  goals: FoodGoals;
  foods: Food[];
  removedFoods: string[];
  exercises: Exercise[];
  removedExercises: string[];
  maxes: Maxes;
}

/** How a record id is read: "workout/2026-10-01", "food/2026-10-01", "doc/goals". */
export function codecFor(id: string): Codec | null {
  const slash = id.indexOf("/");
  const kind = id.slice(0, slash);
  const key = id.slice(slash + 1);
  if (kind === "workout" && /^\d{4,}-\d{2}-\d{2}$/.test(key)) return WORKOUT;
  if (kind === "food" && /^\d{4,}-\d{2}-\d{2}$/.test(key)) return FOOD_DAY;
  if (kind === "doc" && Object.hasOwn(DOCS, key)) return DOCS[key as DocKey];
  return null;
}
