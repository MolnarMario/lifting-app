import { DEFAULT_EXERCISES } from "../data/exercises.ts";
import { DEFAULT_FOODS } from "../data/foods.ts";
import { emptyReadiness, READINESS_KEYS } from "./types.ts";
import type { DayLog, Exercise, IntensityType, Maxes, SetEntry, Stance, Unit } from "./types.ts";
import type { Food, FoodDay, FoodEntry, FoodGoals, QtyUnit } from "./food.ts";
import { emptyGoals } from "./food.ts";
import { roundKg, slugify, toKg, uid } from "./format.ts";
import { codecFor, finite, isObject, normalizeExercises, normalizeIds, withStableIds } from "./normalize.ts";
import type { CopyPlan, RecordStore, StoredRecord } from "./records.ts";
import { describeChange } from "./describe.ts";

/**
 * Brings in data saved by earlier versions, all of it from localStorage:
 *
 *   - The previous release of this app, which kept each kind of data under one
 *     key. Copied over automatically, since its shapes are today's shapes.
 *   - The original single-file build, whose shapes differ. Converted when the
 *     user asks for it.
 *
 * Neither writes to localStorage. The old keys stay exactly as they were
 * found, so putting an import off, retrying it, or running out of space half
 * way costs nothing.
 */

/** Set by the previous release once it had imported the original build's data. */
const OLD_MARKER = "ironlog.migrated.v1";
/** What the previous release copied aside before that import. */
const OLD_BACKUP = "ironlog-legacy-backup.v1";

export const ORIGINAL_KEYS = [
  "ironlog.days",
  "ironlog.food.v1",
  "ironlog.custom",
  "ironlog.removed",
  "ironlog.maxes",
  "ironlog.overrides",
  "macroJournal.v1",
  OLD_MARKER,
  OLD_BACKUP,
] as const;

/** Store facts: what has been copied, and whether the original build's data came across. */
const COPIED = "copied";
const IMPORTED = "legacy-import";

/** Legacy shapes, as they actually appear in storage. */
interface LegacyEntry {
  id?: string;
  groupId?: string;
  exerciseName?: string;
  stance?: string | null;
  weight?: number | null;
  reps?: number | null;
  unit?: string;
  intensityType?: string;
  intensityValue?: number | null;
  straps?: boolean;
  beltless?: boolean;
  kneeGear?: string | null;
  timed?: boolean;
}

interface LegacyDay {
  entries?: LegacyEntry[];
  readinessOn?: boolean;
  readiness?: Record<string, number>;
  notesOn?: boolean;
  notes?: string;
  rating?: number;
  start?: string;
  end?: string;
  manualDuration?: string | number;
}

/** What the old build kept per day beside the food itself. Bodyweight is in kg. */
interface LegacyByDay {
  water?: number;
  monster?: number;
  bw?: number | null;
  bf?: number | null;
}

/**
 * The old food journal. A day is a bare array of entries; water, cans and
 * bodyweight live separately in extra.byDay, and the water goal in extra.water.
 * Older copies of this importer also accepted a day object with its own
 * entries/water/monster/bw, which is still read as a fallback.
 */
interface LegacyFood {
  foods?: unknown[];
  days?: Record<string, unknown>;
  goal?: Record<string, unknown>;
  removedFoods?: unknown[];
  foodOv?: Record<string, Record<string, unknown>>;
  extra?: {
    byDay?: Record<string, LegacyByDay>;
    water?: number;
    monKcal?: number | null;
    monCarbs?: number | null;
  };
}

export interface MigrationReport {
  ran: boolean;
  reason?: string;
  days: number;
  sets: number;
  /** Exercise names with no match in the library, added as custom exercises so their sets survive. */
  createdExercises: string[];
  /** Sets with no rep count, which cannot be represented. */
  skippedNoReps: number;
  /** Sets that never recorded which exercise they were. */
  skippedUnnamed: number;
  customExercises: number;
  foodDays: number;
  foodEntries: number;
  maxes: boolean;
  /** Things the new build has nowhere to put. They stay in the old keys. */
  leftBehind: string[];
  /** Where the old data disagreed with something already here, which was kept. */
  conflicts: string[];
}

function emptyReport(): MigrationReport {
  return {
    ran: false,
    days: 0,
    sets: 0,
    createdExercises: [],
    skippedNoReps: 0,
    skippedUnnamed: 0,
    customExercises: 0,
    foodDays: 0,
    foodEntries: 0,
    maxes: false,
    leftBehind: [],
    conflicts: [],
  };
}

/** The raw text under a localStorage key. Reading works even when writing does not. */
export type ReadRaw = (key: string) => string | null;

export const readLocal: ReadRaw = (key) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Blocked cookies and some private modes refuse even this.
    return null;
  }
};

const DAMAGED = Symbol("damaged");

function parse(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return DAMAGED;
  }
}

const isDateKey = (key: string) => /^\d{4,}-\d{2}-\d{2}$/.test(key);

function asUnit(raw: unknown): Unit {
  return raw === "lb" ? "lb" : "kg";
}

function mapIntensity(raw: unknown): IntensityType {
  if (raw === "RPE") return "rpe";
  if (raw === "%") return "pct";
  return "none";
}

/** A legacy day is the one with an `entries` array; a new one has `sets`. */
function isLegacyDay(day: unknown): day is LegacyDay {
  return isObject(day) && Array.isArray(day.entries) && !Array.isArray(day.sets);
}

/** The old build capitalised these; anything else a hand edit or a later copy left is folded the same way. */
function asStance(raw: unknown): Stance | undefined {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return text === "sumo" || text === "conventional" ? text : undefined;
}

/**
 * Old entries name their exercise; new ones reference an id. This resolves by
 * name against the built-ins first, then anything the user had added.
 */
function buildNameIndex(customs: Exercise[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const e of DEFAULT_EXERCISES) index.set(e.name.toLowerCase(), e.id);
  for (const e of customs) index.set(e.name.toLowerCase(), e.id);
  return index;
}

/** A custom-exercise id no other exercise is using. The same input always gives the same id. */
function freeId(name: string, taken: Set<string>): string {
  const base = "cx-" + (slugify(name) || "exercise");
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

interface DayContext {
  names: Map<string, string>;
  /** Exercises this import adds. */
  added: Exercise[];
  taken: Set<string>;
  report: MigrationReport;
}

/**
 * An exercise name nothing in the library matches becomes a custom exercise, so
 * its sets still have something to belong to.
 */
function resolveExercise(name: string, entry: LegacyEntry, ctx: DayContext): string {
  const known = ctx.names.get(name.toLowerCase());
  if (known) return known;

  const id = freeId(name, ctx.taken);
  ctx.added.push({ id, name, group: "Other", isCustom: true, ...(entry.timed === true ? { timed: true } : {}) });
  ctx.names.set(name.toLowerCase(), id);
  ctx.report.createdExercises.push(name);
  return id;
}

function migrateDay(date: string, legacy: LegacyDay, ctx: DayContext): DayLog {
  const readiness = emptyReadiness();
  for (const key of READINESS_KEYS) {
    const v = legacy.readiness?.[key];
    if (finite(v)) readiness[key] = v;
  }

  const sets: SetEntry[] = [];
  for (const [i, e] of (legacy.entries ?? []).entries()) {
    if (!isObject(e)) continue;
    const name = typeof e.exerciseName === "string" ? e.exerciseName.trim() : "";
    if (name === "") {
      ctx.report.skippedUnnamed++;
      continue;
    }

    // The old form saved an empty weight box as null; that is bodyweight work.
    const weight = finite(e.weight) ? e.weight : 0;
    if (!finite(e.reps) || e.reps <= 0) {
      ctx.report.skippedNoReps++;
      continue;
    }

    const stance = asStance(e.stance);

    sets.push({
      // Made-up ids are derived, not random: a retried import has to recognise
      // the sets it already brought in.
      id: typeof e.id === "string" ? e.id : `legacy-${date}-${i}`,
      groupId: typeof e.groupId === "string" ? e.groupId : `legacy-${date}-g${i}`,
      exerciseId: resolveExercise(name, e, ctx),
      // Legacy weights were stored in whatever unit the set was logged in.
      weight: roundKg(toKg(weight, asUnit(e.unit))),
      reps: e.reps,
      ...(stance ? { stance } : {}),
      intensityType: mapIntensity(e.intensityType),
      intensityValue: finite(e.intensityValue) ? e.intensityValue : null,
      ...(e.beltless === true ? { beltless: true } : {}),
      ...(e.straps === true ? { straps: true } : {}),
      ...(typeof e.kneeGear === "string" ? { kneeGear: e.kneeGear } : {}),
      // Set per set, so a lift the user had marked as timed keeps its seconds
      // even where the library counts reps.
      ...(typeof e.timed === "boolean" ? { measure: e.timed ? "seconds" : "reps" } : {}),
    });
  }

  const manual = Number(legacy.manualDuration);
  return {
    sets: withStableIds(sets),
    readinessOn: legacy.readinessOn === true,
    readiness,
    notesOn: legacy.notesOn === true,
    notes: typeof legacy.notes === "string" ? legacy.notes : "",
    sessionStart: typeof legacy.start === "string" ? legacy.start : "",
    sessionEnd: typeof legacy.end === "string" ? legacy.end : "",
    manualDurationMin: Number.isFinite(manual) && manual > 0 ? manual : null,
    rating: finite(legacy.rating) ? legacy.rating : 0,
  };
}

/**
 * A logged portion. The old build kept the typed unit only when it was oz or
 * fl oz, under `qu`; anything else was entered in g or ml.
 */
function migrateFoodEntry(date: string, raw: unknown, i: number): FoodEntry | null {
  if (!isObject(raw) || !finite(raw.qty)) return null;
  const type = raw.type === "liquid" ? "liquid" : "solid";
  const typed = raw.qu ?? raw.unit;
  const unit: QtyUnit =
    type === "liquid" ? (typed === "floz" ? "floz" : "ml") : typed === "oz" ? "oz" : "g";
  const macro = (v: unknown) => (finite(v) ? v : 0);

  return {
    id: typeof raw.id === "string" ? raw.id : `legacy-${date}-${i}`,
    foodId: typeof raw.foodId === "string" ? raw.foodId : "",
    name: typeof raw.name === "string" ? raw.name : "Food",
    type,
    qty: raw.qty,
    unit,
    kcal: macro(raw.kcal),
    fat: macro(raw.fat),
    carbs: macro(raw.carbs),
    fiber: macro(raw.fiber),
    protein: macro(raw.protein),
  };
}

interface FoodPlan {
  foods: Food[];
  days: Record<string, FoodDay>;
  goal: FoodGoals;
  removedFoods: string[];
}

function migrateFood(legacy: LegacyFood, report: MigrationReport): FoodPlan {
  const byDay = isObject(legacy.extra?.byDay) ? legacy.extra.byDay : {};
  const rawDays = isObject(legacy.days) ? legacy.days : {};
  const keys = [...new Set([...Object.keys(rawDays), ...Object.keys(byDay)])].filter(isDateKey).sort();

  let bodyFat = 0;
  const days: Record<string, FoodDay> = {};
  for (const key of keys) {
    const value = rawDays[key];
    const dayObject = isObject(value) ? value : null;
    const rawEntries = Array.isArray(value) ? value : Array.isArray(dayObject?.entries) ? dayObject.entries : [];
    const extra: LegacyByDay = isObject(byDay[key]) ? byDay[key] : {};

    const entries = withStableIds(
      rawEntries.map((e, i) => migrateFoodEntry(key, e, i)).filter((e): e is FoodEntry => e !== null),
    );
    const water = finite(extra.water) ? extra.water : finite(dayObject?.water) ? dayObject.water : 0;
    const cans = finite(extra.monster) ? extra.monster : finite(dayObject?.monster) ? dayObject.monster : 0;
    const bw = finite(extra.bw) && extra.bw > 0 ? extra.bw : finite(dayObject?.bw) ? dayObject.bw : null;
    if (finite(extra.bf) && extra.bf > 0) bodyFat++;

    if (entries.length === 0 && water <= 0 && cans <= 0 && bw === null) continue;
    days[key] = { entries, water: Math.max(0, water), bw, cans: Math.max(0, Math.round(cans)) };
    report.foodDays++;
    report.foodEntries += entries.length;
  }

  const goal = emptyGoals();
  for (const key of Object.keys(goal) as (keyof typeof goal)[]) {
    const v = legacy.goal?.[key];
    goal[key] = finite(v) && v > 0 ? v : null;
  }
  // The old build kept the water goal beside the other extras, not in goal.
  if (goal.water === null && finite(legacy.extra?.water) && legacy.extra.water > 0) {
    goal.water = legacy.extra.water;
  }

  const foods = (Array.isArray(legacy.foods) ? legacy.foods : []).filter(
    (f): f is Food => isObject(f) && typeof f.id === "string" && typeof f.name === "string",
  );
  const removedFoods = Array.isArray(legacy.removedFoods)
    ? legacy.removedFoods.filter((x): x is string => typeof x === "string")
    : [];

  // Edits to a built-in food. The new pantry has no overrides, so an edited
  // built-in becomes a custom food carrying the edits, and the original is hidden.
  const taken = new Set([...foods.map((f) => f.id), ...DEFAULT_FOODS.map((f) => f.id)]);
  for (const [id, override] of Object.entries(isObject(legacy.foodOv) ? legacy.foodOv : {})) {
    const builtin = DEFAULT_FOODS.find((f) => f.id === id);
    if (!builtin || !isObject(override) || removedFoods.includes(id)) continue;

    const merged: Food = { ...builtin };
    if (typeof override.name === "string" && override.name.trim() !== "") merged.name = override.name.trim();
    if (typeof override.cat === "string") merged.cat = override.cat;
    if (override.type === "solid" || override.type === "liquid") merged.type = override.type;
    for (const macro of ["kcal", "fat", "carbs", "fiber", "protein"] as const) {
      if (finite(override[macro]) && override[macro] >= 0) merged[macro] = override[macro];
    }

    const base = "cf-" + (slugify(merged.name) || id);
    let customId = base;
    for (let n = 2; taken.has(customId); n++) customId = `${base}-${n}`;
    taken.add(customId);

    foods.push({ ...merged, id: customId });
    removedFoods.push(id);
  }

  if (bodyFat > 0) {
    report.leftBehind.push(`${bodyFat} body-fat ${bodyFat === 1 ? "reading" : "readings"}`);
  }
  // The old build counted a can as monKcal (default 10) and monCarbs (default
  // 2 g); the new one counts 10 kcal and no carbs. Only matters if cans came
  // across, and then even the defaults lose 2 g of carbs a can.
  const cansImported = Object.values(days).reduce((sum, d) => sum + d.cans, 0);
  const monKcal = legacy.extra?.monKcal;
  const monCarbs = legacy.extra?.monCarbs;
  const kcalPerCan = finite(monKcal) && monKcal > 0 ? monKcal : 10;
  const carbsPerCan = finite(monCarbs) && monCarbs >= 0 ? monCarbs : 2;
  if (cansImported > 0 && (carbsPerCan > 0 || kcalPerCan !== 10)) {
    report.leftBehind.push(
      `the old can settings (${kcalPerCan} kcal and ${carbsPerCan} g carbs a can; cans now count 10 kcal and no carbs)`,
    );
  }

  return { foods, days, goal, removedFoods };
}

// --- the previous release ----------------------------------------------------

interface SavedRecord {
  id: string;
  value: unknown;
}

/** A note can come from a backup file, so its shape is checked like any other data. */
function asCopied(raw: unknown): Copied | undefined {
  if (!isObject(raw) || typeof raw.signature !== "string" || !isObject(raw.source)) return undefined;
  const source = Object.entries(raw.source).filter((e): e is [string, string] => typeof e[1] === "string");
  return { signature: raw.signature, source: Object.fromEntries(source) };
}

const COPY_KEYS = ["ironlog.days", "ironlog.food.v1", "ironlog.custom", "ironlog.removed", "ironlog.maxes"] as const;

/** Splits the previous release's keys into records. Days and maxes in the original build's shape are left for the import. */
function planCopy(read: ReadRaw): { records: SavedRecord[]; damaged: string[] } {
  const records: SavedRecord[] = [];
  const damaged: string[] = [];
  const load = (key: string) => {
    const value = parse(read(key));
    if (value !== DAMAGED) return value;
    damaged.push(key);
    return null;
  };

  const days = load("ironlog.days");
  for (const [date, day] of Object.entries(isObject(days) ? days : {})) {
    if (isDateKey(date) && isObject(day) && !isLegacyDay(day)) records.push({ id: `workout/${date}`, value: day });
  }

  const food = load("ironlog.food.v1");
  if (isObject(food)) {
    for (const [date, day] of Object.entries(isObject(food.days) ? food.days : {})) {
      if (isDateKey(date) && isObject(day)) records.push({ id: `food/${date}`, value: day });
    }
    if (isObject(food.goal)) records.push({ id: "doc/goals", value: food.goal });
    if (Array.isArray(food.foods)) records.push({ id: "doc/foods", value: food.foods });
    if (Array.isArray(food.removedFoods)) records.push({ id: "doc/removedFoods", value: food.removedFoods });
  }

  const custom = load("ironlog.custom");
  if (Array.isArray(custom)) records.push({ id: "doc/exercises", value: custom });
  const removed = load("ironlog.removed");
  if (Array.isArray(removed)) records.push({ id: "doc/removedExercises", value: removed });
  const maxes = load("ironlog.maxes");
  // With a unit beside them these are the original build's, possibly in pounds.
  if (isObject(maxes) && typeof maxes.unit !== "string") records.push({ id: "doc/maxes", value: maxes });

  return { records, damaged };
}

/** FNV-1a. Only ever compared with itself, to notice that something changed. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

interface Copied {
  /** What the old keys looked like when they were last copied. */
  signature: string;
  /** Their text at that point, or the last readable one: what a later change is measured against. */
  source: Record<string, string>;
}

/**
 * What the previous release saved that is not in the store yet. Asked on every
 * start, but there is only something to do when the old keys changed since last
 * time, which happens if a tab left open across an update kept writing to them.
 * That tab's changes are then merged like any other tab's. Also returns the
 * keys that could not be read, and the records being copied that only partly could.
 */
export function planCopyForward(
  getMeta: (key: string) => unknown,
  read: ReadRaw = readLocal,
): { plan: CopyPlan | null; damaged: string[] } {
  const signature = COPY_KEYS.map((key) => hash(read(key) ?? "")).join("|");
  const before = asCopied(getMeta(COPIED));
  const now = planCopy(read);
  // Dropped on the way in, so the store never sees that something was missing.
  const partial = now.records.filter((r) => !codecFor(r.id)!.intact(r.value)).map((r) => r.id);
  if (before?.signature === signature) return { plan: null, damaged: now.damaged };
  if (before === undefined && COPY_KEYS.every((key) => read(key) === null)) return { plan: null, damaged: [] };

  const last = new Map(planCopy((key) => before?.source[key] ?? null).records.map((r) => [r.id, r.value]));
  const records: CopyPlan["records"] = new Map();
  for (const { id, value } of now.records) {
    const from = last.get(id);
    if (from !== undefined && JSON.stringify(from) === JSON.stringify(value)) continue;
    // Null is an empty record: that tab started it. Undefined is a first copy.
    records.set(id, {
      from: from ?? (before === undefined ? undefined : null),
      to: id === "doc/exercises" ? archiveDeleted(from, value) : value,
    });
  }

  const source = { ...before?.source };
  for (const key of COPY_KEYS) {
    const raw = read(key);
    if (raw !== null && !now.damaged.includes(key)) source[key] = raw;
  }
  const metaValue: Copied = { signature, source };
  return { plan: { records, metaKey: COPIED, metaValue }, damaged: [...now.damaged, ...partial.filter((id) => records.has(id))] };
}

/** The previous release's keys behind each part of the log that can be cleared on its own. */
export const OLD_KEYS = {
  workouts: ["ironlog.days"],
  food: ["ironlog.food.v1"],
  exercises: ["ironlog.custom", "ironlog.removed", "ironlog.maxes"],
} as const;

/**
 * The note of what was copied, saying these keys are dealt with as they stand.
 * Without it, clearing data that had yet to be copied would bring it back on the
 * next start. Whatever else was not copied yet still will be.
 */
export function noteHandled(latest: Map<string, StoredRecord>, keys: readonly string[], read: ReadRaw = readLocal): StoredRecord {
  const id = `meta/${COPIED}`;
  const source = { ...asCopied(latest.get(id)?.value)?.source };
  for (const key of keys) {
    const raw = read(key);
    if (raw !== null) source[key] = raw;
  }
  const value: Copied = { signature: "", source };
  return { id, rev: uid(), value };
}

/** The previous release deleted definitions outright. Here that means archived, so old sets keep their name. */
function archiveDeleted(from: unknown, to: unknown): Exercise[] {
  const kept = normalizeExercises(to);
  const gone = normalizeExercises(from).filter((e) => !kept.some((k) => k.id === e.id));
  return [...kept, ...gone.map((e) => ({ ...e, archived: true }))];
}

/**
 * Puts back the old keys a backup carried, on a device that has none, so data
 * from the original build that was never imported can still be. The note of what
 * was copied goes first: without it the next start would copy those keys again.
 * "left out" means the file holds old data that did not make it here.
 */
export async function restoreOriginals(
  store: RecordStore,
  originals: Record<string, string>,
  meta: Record<string, unknown>,
): Promise<"done" | "left out"> {
  const read: ReadRaw = (key) => originals[key] ?? null;
  if (ORIGINAL_KEYS.every((key) => read(key) === null || read(key) === readLocal(key))) return "done";
  if (store.getMeta(COPIED) !== undefined || ORIGINAL_KEYS.some((key) => readLocal(key) !== null)) {
    // This device has old data of its own there. It only matters if the
    // backup's was never imported; otherwise the log itself has it.
    return migrationAvailable(store, read, isObject(meta[IMPORTED])) ? "left out" : "done";
  }
  const copied = asCopied(meta[COPIED]);
  if (copied) await store.writeMeta(COPIED, copied);
  if (isObject(meta[IMPORTED])) await store.writeMeta(IMPORTED, meta[IMPORTED]);
  for (const key of ORIGINAL_KEYS) {
    if (originals[key] !== undefined) window.localStorage.setItem(key, originals[key]);
  }
  store.noteChanged();
  return "done";
}

// --- the original build ------------------------------------------------------

/** Works out the whole import without writing anything. */
function planImport(store: RecordStore, read: ReadRaw): { records: SavedRecord[]; report: MigrationReport } {
  const report = emptyReport();
  const records: SavedRecord[] = [];
  // The previous release's import already handled everything but, sometimes, the food.
  const foodOnly = read(OLD_MARKER) !== null;

  if (!foodOnly) {
    const rawCustom = parse(read("ironlog.custom"));
    const legacyCustoms = normalizeExercises(
      (Array.isArray(rawCustom) ? rawCustom : [])
        .filter((c): c is Record<string, unknown> => isObject(c) && typeof c.name === "string")
        .map((c) => ({ ...c, id: typeof c.id === "string" ? c.id : "cx-" + slugify(String(c.name)) })),
    );
    // From here on every exercise has one id, whichever build it came from.
    const here = store.view("doc").exercises;
    const used = new Set([...DEFAULT_EXERCISES, ...here].map((e) => e.id));
    for (const exercise of legacyCustoms) {
      const match = here.find((e) => e.name.trim().toLowerCase() === exercise.name.trim().toLowerCase());
      if (match) exercise.id = match.id;
      else if (used.has(exercise.id)) exercise.id = freeId(exercise.name, used);
    }
    const known = [...legacyCustoms, ...here];
    const ctx: DayContext = {
      names: buildNameIndex(known),
      added: [],
      taken: new Set([...DEFAULT_EXERCISES, ...known].map((e) => e.id)),
      report,
    };

    const days = parse(read("ironlog.days"));
    for (const [date, value] of Object.entries(isObject(days) ? days : {})) {
      if (!isDateKey(date) || !isLegacyDay(value)) continue;
      const day = migrateDay(date, value, ctx);
      records.push({ id: `workout/${date}`, value: day });
      report.days++;
      report.sets += day.sets.length;
    }

    // Those already here come along too, as the sets may belong to them.
    const arriving = [...legacyCustoms, ...ctx.added];
    const exercises = [...arriving, ...here.filter((e) => !arriving.some((a) => a.id === e.id))];
    if (exercises.length > 0) records.push({ id: "doc/exercises", value: exercises });
    report.customExercises = legacyCustoms.length;
    report.createdExercises.sort();

    const removed = normalizeIds(parse(read("ironlog.removed")));
    if (removed.length > 0) records.push({ id: "doc/removedExercises", value: removed });

    // Maxes were stored in the display unit, with the unit alongside.
    const maxes = legacyMaxes(read);
    if (maxes !== null) {
      records.push({ id: "doc/maxes", value: maxes });
      report.maxes = true;
    }

    const edited = overrideCount(read);
    if (edited > 0) {
      report.leftBehind.push(`edits to ${edited} built-in ${edited === 1 ? "exercise" : "exercises"}`);
    }
  }

  const food = legacyFood(read);
  if (food !== null) {
    const plan = migrateFood(food, report);
    for (const [date, day] of Object.entries(plan.days)) records.push({ id: `food/${date}`, value: day });
    records.push({ id: "doc/goals", value: plan.goal });
    if (plan.foods.length > 0) records.push({ id: "doc/foods", value: plan.foods });
    if (plan.removedFoods.length > 0) records.push({ id: "doc/removedFoods", value: plan.removedFoods });
  }

  return { records, report };
}

function legacyMaxes(read: ReadRaw): Maxes | null {
  const raw = parse(read("ironlog.maxes"));
  if (!isObject(raw) || typeof raw.unit !== "string") return null;
  const unit = asUnit(raw.unit);
  const kg = (v: unknown) => (finite(v) && v > 0 ? roundKg(toKg(v, unit)) : null);
  const maxes = { squat: kg(raw.squat), bench: kg(raw.bench), deadlift: kg(raw.deadlift) };
  return Object.values(maxes).some((v) => v !== null) ? maxes : null;
}

function overrideCount(read: ReadRaw): number {
  const raw = parse(read("ironlog.overrides"));
  return isObject(raw) ? Object.keys(raw).length : 0;
}

/** The old food journal, or null when it is missing or was never used. */
function legacyFood(read: ReadRaw): LegacyFood | null {
  const raw = parse(read("macroJournal.v1"));
  if (!isObject(raw)) return null;
  const food = raw as LegacyFood;
  const used =
    [food.foods, food.removedFoods].some((list) => Array.isArray(list) && list.length > 0) ||
    [food.days, food.foodOv, food.extra?.byDay].some((map) => isObject(map) && Object.keys(map).length > 0) ||
    [...Object.values(isObject(food.goal) ? food.goal : {}), food.extra?.water].some((v) => finite(v) && v > 0);
  return used ? food : null;
}

/**
 * The previous release skipped the old food journal when any new food data
 * existed, and marked the import finished all the same. Telling the two apart
 * takes looking for the old entries among the new ones.
 */
function foodWasSkipped(store: RecordStore, food: LegacyFood): boolean {
  const saved = store.view("food");
  const plan = migrateFood(food, emptyReport());
  const days = Object.entries(plan.days);
  // Entries have ids, so they tell for certain. A day's water or weight can
  // match by coincidence, and only counts when there is nothing better.
  if (days.some(([, day]) => day.entries.length > 0)) {
    return !days.some(([date, day]) => day.entries.some((e) => saved[date]?.entries.some((n) => n.id === e.id)));
  }
  if (days.length > 0) {
    return !days.some(([date, day]) => {
      const now = saved[date];
      return now && ((day.water > 0 && now.water === day.water) || (day.bw !== null && now.bw === day.bw));
    });
  }
  // Only a pantry, or goals. The pantry decides if there is one: the same target
  // in both proves nothing.
  const { foods, removedFoods, goals } = store.view("doc");
  if (plan.foods.length + plan.removedFoods.length > 0) {
    return !plan.foods.some((f) => foods.some((n) => n.id === f.id)) && !plan.removedFoods.some((id) => removedFoods.includes(id));
  }
  const targets = (Object.keys(plan.goal) as (keyof FoodGoals)[]).filter((key) => plan.goal[key] !== null);
  return targets.length > 0 && !targets.some((key) => goals[key] === plan.goal[key]);
}

/** True when the original build left data here that has not been imported. */
export function migrationAvailable(
  store: RecordStore,
  read: ReadRaw = readLocal,
  imported = store.getMeta(IMPORTED) !== undefined,
): boolean {
  if (imported) return false;
  const food = legacyFood(read);
  if (read(OLD_MARKER) !== null) return food !== null && foodWasSkipped(store, food);

  const days = parse(read("ironlog.days"));
  return (
    food !== null ||
    (isObject(days) && Object.values(days).some(isLegacyDay)) ||
    legacyMaxes(read) !== null ||
    // Edits to built-in exercises are all some old installs have. The import
    // cannot carry them, but it is how the user finds out they stayed behind.
    overrideCount(read) > 0
  );
}

/**
 * Imports the original build's data into whatever is here now. It is only
 * marked as done after the result has been read back, and doing it again after
 * an interruption adds nothing twice.
 */
export async function runMigration(store: RecordStore, read: ReadRaw = readLocal): Promise<MigrationReport> {
  // Also reads the database if that had not worked yet, which may show the import was already done.
  if (!(await store.flush())) return { ...emptyReport(), reason: store.getStatus().error ?? "the browser refused to save it" };
  if (!migrationAvailable(store, read)) return { ...emptyReport(), reason: "nothing left to import" };

  try {
    const { records, report } = planImport(store, read);
    const { conflicts } = await store.mergeIn(records);
    report.conflicts = conflicts.map((c) => describeChange(c.recordId, c.path, c.kept));
    report.ran = true;
    await store.writeMeta(IMPORTED, { at: new Date().toISOString(), days: report.days, foodDays: report.foodDays });
    return report;
  } catch (cause) {
    const reason = cause instanceof Error && cause.message !== "" ? cause.message : "the browser refused to save it";
    return { ...emptyReport(), reason };
  }
}
