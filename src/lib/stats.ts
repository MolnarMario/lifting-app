/**
 * Every number the Progress and Trends panes draw, derived here as pure
 * functions so the charts stay dumb and the maths stays testable.
 *
 * Weights are canonical kg throughout — exactly as they are stored. Conversion
 * to the display unit happens at render, never here, so flipping kg/lb can
 * never walk a stored value.
 */

import { DEFAULT_EXERCISES } from "../data/exercises.ts";
import { estimate1RM, isPlausibleDate, sessionMinutes } from "./format.ts";
import { ateSomething, dayKcal, dayTotals } from "./food.ts";
import type { FoodDay, FoodGoals } from "./food.ts";
import type { DayLog, Exercise, SetEntry } from "./types.ts";
import { READINESS_KEYS } from "./types.ts";
import { eachDay, eachWeek, weekStart } from "./chart.ts";
import type { Datum } from "./chart.ts";

export type DayMap = Record<string, DayLog>;
export type FoodDayMap = Record<string, FoodDay>;

export interface Range {
  from: string;
  to: string;
}

/** A week bucket, keyed by its Monday. */
export interface WeekBucket<T> {
  week: string;
  value: T;
}

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** Whether a set is a timed hold, whose `reps` are seconds rather than reps. */
export type IsTimed = (set: SetEntry) => boolean;

/**
 * Builds an IsTimed. What the set itself recorded wins; older sets that did not
 * record it go by their exercise. Pass the full catalog, removed exercises
 * included: taking a hold out of the pickers does not make its old sets reps.
 */
export function timedIn(catalog: Exercise[]): IsTimed {
  const timed = new Set([...DEFAULT_EXERCISES, ...catalog].filter((e) => e.timed).map((e) => e.id));
  return (set) => (set.measure === undefined ? timed.has(set.exerciseId) : set.measure === "seconds");
}

/**
 * Volume in kg for a list of sets. Bodyweight work at 0 kg contributes 0, and
 * timed holds contribute nothing: 20 kg held for 60 seconds is not 1,200 kg
 * of lifting.
 */
export function setVolume(sets: SetEntry[], isTimed?: IsTimed): number {
  return sum(sets.map((s) => (isTimed?.(s) ? 0 : s.weight * s.reps)));
}

/**
 * The earliest and latest day with anything logged, across both modules. Used
 * to resolve the "All" range without guessing.
 */
export function dataBounds(days: DayMap, foodDays: FoodDayMap): Range | null {
  const keys = [
    ...Object.entries(days)
      .filter(([, d]) => d.sets.length > 0)
      .map(([k]) => k),
    ...Object.entries(foodDays)
      .filter(([, d]) => d.entries.length > 0 || d.bw !== null || d.water > 0 || d.cans > 0)
      .map(([k]) => k),
  ]
    // One mistyped year would otherwise stretch every chart back to it.
    .filter(isPlausibleDate)
    .sort();

  if (keys.length === 0) return null;
  return { from: keys[0], to: keys[keys.length - 1] };
}

// --- training ----------------------------------------------------------------

export interface E1rmPoint {
  key: string;
  /** Best estimated 1RM of the day, kg. */
  e1rm: number;
  /** The set that produced it. */
  weight: number;
  reps: number;
  /** This day beat every day before it, including the days before the range. */
  pr: boolean;
}

/** The set with the highest estimate, or null when none of them can support one. */
function bestSet(day: DayLog | undefined, exerciseId: string, isTimed?: IsTimed): { set: SetEntry; e1rm: number } | null {
  let best: { set: SetEntry; e1rm: number } | null = null;
  for (const set of day?.sets ?? []) {
    if (set.exerciseId !== exerciseId || !countsForMax(set, isTimed)) continue;
    const e1rm = estimate1RM(set.weight, set.reps);
    if (best === null || e1rm > best.e1rm) best = { set, e1rm };
  }
  return best;
}

/** Bodyweight work logged at zero would estimate a 0 kg max, and a hold's seconds are not reps. */
function countsForMax(set: SetEntry, isTimed?: IsTimed): boolean {
  return set.weight > 0 && set.reps > 0 && !isTimed?.(set);
}

/**
 * One point per session, taking the set with the highest Epley estimate rather
 * than the heaviest weight — a hard triple can out-rank a lighter single, and
 * that is the point of the estimate.
 *
 * A PR is a PR against everything logged before it. Judging it within the
 * range would call the first session on screen a record every time.
 */
export function e1rmSeries(days: DayMap, exerciseId: string, range: Range, isTimed?: IsTimed): E1rmPoint[] {
  const out: E1rmPoint[] = [];
  let best = 0;
  for (const key of Object.keys(days)) {
    if (key >= range.from || !isPlausibleDate(key)) continue;
    best = Math.max(best, bestSet(days[key], exerciseId, isTimed)?.e1rm ?? 0);
  }

  for (const key of eachDay(range.from, range.to)) {
    const top = bestSet(days[key], exerciseId, isTimed);
    if (top === null) continue;
    const pr = top.e1rm > best;
    if (pr) best = top.e1rm;
    out.push({ key, e1rm: top.e1rm, weight: top.set.weight, reps: top.set.reps, pr });
  }

  return out;
}

/**
 * The lift a chart should open on: the one with the most sets that can be
 * charted. Limited to `library`, so a lift the user has removed cannot win on
 * the strength of its history.
 */
export function mostLoggedLift(days: DayMap, library: Exercise[], isTimed: IsTimed): string {
  const counts = new Map(library.filter((e) => !e.timed).map((e) => [e.id, 0]));
  for (const day of Object.values(days)) {
    for (const set of day.sets) {
      const count = counts.get(set.exerciseId);
      if (count !== undefined && countsForMax(set, isTimed)) counts.set(set.exerciseId, count + 1);
    }
  }
  let best = "";
  let most = -1;
  for (const [id, count] of counts) {
    if (count > most) {
      best = id;
      most = count;
    }
  }
  return best;
}

/**
 * Weekly tonnage in kg. Every week in the range appears, including the empty
 * ones — a gap in training is information, not a missing bar.
 */
export function weeklyVolume(
  days: DayMap,
  range: Range,
  filter?: (set: SetEntry) => boolean,
  isTimed?: IsTimed,
): WeekBucket<number>[] {
  const totals = new Map<string, number>();
  for (const week of eachWeek(range.from, range.to)) totals.set(week, 0);

  for (const key of eachDay(range.from, range.to)) {
    const sets = days[key]?.sets ?? [];
    if (sets.length === 0) continue;
    const week = weekStart(key);
    if (!totals.has(week)) continue;
    const matching = filter ? sets.filter(filter) : sets;
    totals.set(week, (totals.get(week) ?? 0) + setVolume(matching, isTimed));
  }

  return [...totals].map(([week, value]) => ({ week, value }));
}

/**
 * Sets per muscle group per week. Every logged set counts, warm-ups included:
 * nothing in the log says how hard a set without an RPE was.
 */
export function weeklySetsByGroup(
  days: DayMap,
  catalog: Exercise[],
  range: Range,
  groups: readonly string[],
): WeekBucket<Record<string, number>>[] {
  const groupOf = new Map(catalog.map((e) => [e.id, e.group]));
  const blank = () => Object.fromEntries(groups.map((g) => [g, 0])) as Record<string, number>;

  const weeks = new Map<string, Record<string, number>>();
  for (const week of eachWeek(range.from, range.to)) weeks.set(week, blank());

  for (const key of eachDay(range.from, range.to)) {
    const sets = days[key]?.sets ?? [];
    if (sets.length === 0) continue;
    const bucket = weeks.get(weekStart(key));
    if (!bucket) continue;
    for (const s of sets) {
      const group: string = groupOf.get(s.exerciseId) ?? "Other";
      // An exercise whose group was renamed or deleted still counts, under Other.
      const slot: string = group in bucket ? group : "Other";
      if (slot in bucket) bucket[slot]++;
    }
  }

  return [...weeks].map(([week, value]) => ({ week, value }));
}

export interface PersonalRecord {
  exerciseId: string;
  /** Best estimated 1RM ever logged for this lift, kg. */
  e1rm: number;
  /** The set that produced it. */
  weight: number;
  reps: number;
  /** The day it was first hit. */
  key: string;
  /** Heaviest weight ever moved, which is often a different session. */
  topWeight: number;
  topWeightReps: number;
  topWeightKey: string;
  /** Set within the range currently on screen. */
  recent: boolean;
}

/**
 * The best estimated 1RM for every lift, most recently set first.
 *
 * All-time by design: a record does not stop being a record because the chart
 * above is showing four weeks. The range only decides which rows are flagged as
 * newly set, and where to stop: a session planned for next week is not a record.
 *
 * Ties keep the earlier date — matching a record is not setting one, so the
 * day it first went up is the day that belongs in the list.
 */
export function personalRecords(
  days: DayMap,
  library: Exercise[],
  range: Range,
  isTimed: IsTimed = timedIn(library),
): PersonalRecord[] {
  // Timed holds have no meaningful one-rep max, and a lift the user has taken
  // out of their library should not resurface here.
  const eligible = new Map(library.filter((e) => !e.timed).map((e) => [e.id, e]));
  const best = new Map<string, PersonalRecord>();

  for (const key of Object.keys(days).sort()) {
    if (key > range.to || !isPlausibleDate(key)) continue;
    for (const s of days[key].sets) {
      if (!eligible.has(s.exerciseId) || !countsForMax(s, isTimed)) continue;

      const est = estimate1RM(s.weight, s.reps);
      const current = best.get(s.exerciseId);

      if (!current) {
        best.set(s.exerciseId, {
          exerciseId: s.exerciseId,
          e1rm: est,
          weight: s.weight,
          reps: s.reps,
          key,
          topWeight: s.weight,
          topWeightReps: s.reps,
          topWeightKey: key,
          recent: key >= range.from,
        });
        continue;
      }

      if (est > current.e1rm) {
        current.e1rm = est;
        current.weight = s.weight;
        current.reps = s.reps;
        current.key = key;
        current.recent = key >= range.from;
      }
      if (s.weight > current.topWeight) {
        current.topWeight = s.weight;
        current.topWeightReps = s.reps;
        current.topWeightKey = key;
      }
    }
  }

  return [...best.values()].sort((a, b) => b.key.localeCompare(a.key) || b.e1rm - a.e1rm);
}

export interface HeatCell {
  key: string;
  sets: number;
  /** Position in the grid — column is the week, row is Mon..Sun. */
  week: number;
  weekday: number;
  /**
   * Before the range starts. The first column still begins on Monday, so a
   * range starting mid-week leaves cells that belong to no part of it; they
   * draw as padding rather than showing training the range excludes.
   */
  outside: boolean;
}

/** A GitHub-style grid of training days: one column per week, Mon at the top. */
export function sessionHeatmap(days: DayMap, range: Range): { cells: HeatCell[]; weeks: string[] } {
  const weeks = eachWeek(range.from, range.to);
  const index = new Map(weeks.map((w, i) => [w, i]));
  const cells: HeatCell[] = [];

  for (const key of eachDay(weeks[0] ?? range.from, range.to)) {
    const week = index.get(weekStart(key));
    if (week === undefined) continue;
    const [y, m, d] = key.split("-").map(Number);
    const outside = key < range.from;
    cells.push({
      key,
      sets: outside ? 0 : (days[key]?.sets.length ?? 0),
      week,
      weekday: (new Date(y, m - 1, d).getDay() + 6) % 7,
      outside,
    });
  }

  return { cells, weeks };
}

export interface TrainingKpis {
  sessions: number;
  sets: number;
  /** kg. */
  volume: number;
  /** Minutes, averaged over the sessions that recorded a time. */
  avgMinutes: number | null;
  /** 0..5, averaged over the sessions that were rated. */
  avgRating: number | null;
  /** 0..5, averaged over the days readiness was filled in. */
  avgReadiness: number | null;
  /** Sessions per week over the range, for the "is this sustainable" read. */
  perWeek: number;
  /** Longest run of consecutive weeks with at least one session. */
  bestWeekStreak: number;
}

export function trainingKpis(days: DayMap, range: Range, isTimed?: IsTimed): TrainingKpis {
  let sessions = 0;
  let sets = 0;
  let volume = 0;
  const minutes: number[] = [];
  const ratings: number[] = [];
  const readiness: number[] = [];

  for (const key of eachDay(range.from, range.to)) {
    const day = days[key];
    if (!day || day.sets.length === 0) continue;
    sessions++;
    sets += day.sets.length;
    volume += setVolume(day.sets, isTimed);

    const mins = sessionMinutes(day);
    if (mins !== null && mins > 0) minutes.push(mins);
    if (day.rating > 0) ratings.push(day.rating);

    if (day.readinessOn) {
      const scores = READINESS_KEYS.map((k) => day.readiness[k]).filter((v) => v > 0);
      if (scores.length > 0) readiness.push(sum(scores) / scores.length);
    }
  }

  const weeks = eachWeek(range.from, range.to);
  const trained = new Set<string>();
  for (const key of eachDay(range.from, range.to)) {
    if ((days[key]?.sets.length ?? 0) > 0) trained.add(weekStart(key));
  }

  let streak = 0;
  let best = 0;
  for (const week of weeks) {
    streak = trained.has(week) ? streak + 1 : 0;
    if (streak > best) best = streak;
  }

  const mean = (ns: number[]) => (ns.length === 0 ? null : sum(ns) / ns.length);

  return {
    sessions,
    sets,
    volume,
    avgMinutes: mean(minutes),
    avgRating: mean(ratings),
    avgReadiness: mean(readiness),
    perWeek: weeks.length === 0 ? 0 : sessions / weeks.length,
    bestWeekStreak: best,
  };
}

/** The earliest day with any food data, or null. */
export function earliestFoodDay(foodDays: FoodDayMap): string | null {
  return dataBounds({}, foodDays)?.from ?? null;
}

/** The latest weigh-in on or before a day. One pass, no sorting: this reruns on every water tap. */
export function latestBodyweight(foodDays: FoodDayMap, through: string): number | null {
  let latest = "";
  for (const key in foodDays) {
    if (key > latest && key <= through && foodDays[key].bw !== null) latest = key;
  }
  return latest === "" ? null : foodDays[latest].bw;
}

// --- nutrition ---------------------------------------------------------------

/**
 * Daily calories across the range. Days with nothing logged come back as null
 * rather than zero: an unlogged day is missing data, and drawing it as a zero
 * would libel the user's adherence.
 */
export function kcalSeries(foodDays: FoodDayMap, range: Range): Datum[] {
  return eachDay(range.from, range.to).map((key) => {
    const day = foodDays[key];
    return { key, value: ateSomething(day) ? dayKcal(day) : null };
  });
}

export type MacroKey = "protein" | "carbs" | "fat" | "fiber";

/** Daily grams of one macro, null on unlogged days. */
export function macroSeries(foodDays: FoodDayMap, range: Range, macro: MacroKey): Datum[] {
  return eachDay(range.from, range.to).map((key) => {
    const day = foodDays[key];
    return { key, value: ateSomething(day) ? dayTotals(day)[macro] : null };
  });
}

/** Daily bodyweight in kg, null on days without a weigh-in. */
export function bodyweightSeries(foodDays: FoodDayMap, range: Range): Datum[] {
  return eachDay(range.from, range.to).map((key) => ({ key, value: foodDays[key]?.bw ?? null }));
}

/** Daily water in ml, null on unlogged days. */
export function waterSeries(foodDays: FoodDayMap, range: Range): Datum[] {
  return eachDay(range.from, range.to).map((key) => {
    const day = foodDays[key];
    return { key, value: day && day.water > 0 ? day.water : null };
  });
}

/**
 * Protein per kg of bodyweight — the number that actually matters, and the one
 * the Today pane already shows for a single day. Needs both a weigh-in and a
 * food log, so it is sparser than either series alone; the most recent weight
 * on or before the day carries forward, since nobody weighs in daily.
 */
export function proteinPerKgSeries(foodDays: FoodDayMap, range: Range): Datum[] {
  let carried: number | null = null;

  // Walk from the first weigh-in on or before the range so day one is not blank
  // just because the last weigh-in was a few days earlier.
  const earlier = Object.keys(foodDays)
    .filter((k) => k < range.from && foodDays[k].bw !== null)
    .sort();
  if (earlier.length > 0) carried = foodDays[earlier[earlier.length - 1]].bw;

  return eachDay(range.from, range.to).map((key) => {
    const day = foodDays[key];
    if (day?.bw != null) carried = day.bw;
    if (!ateSomething(day) || carried === null || carried <= 0) return { key, value: null };
    return { key, value: dayTotals(day).protein / carried };
  });
}

export interface MacroShare {
  key: string;
  /** Shares of protein + fat + carbs, 0..1. */
  protein: number;
  fat: number;
  carbs: number;
  /** Grams, not a share. */
  fiber: number;
}

/**
 * Each logged day's protein, fat and carbs as a share of their total.
 *
 * Fiber stays out of the split and comes back in grams. Some labels count it
 * inside carbs (the US, and the built-in foods here) and some beside them (the
 * EU), and the log does not say which, so adding it on top would count it twice
 * for half the pantry.
 */
export function macroShareSeries(foodDays: FoodDayMap, range: Range): MacroShare[] {
  const out: MacroShare[] = [];

  for (const key of eachDay(range.from, range.to)) {
    const day = foodDays[key];
    if (!ateSomething(day)) continue;

    const t = dayTotals(day);
    const total = t.protein + t.fat + t.carbs;
    if (total <= 0) continue;

    out.push({ key, protein: t.protein / total, fat: t.fat / total, carbs: t.carbs / total, fiber: t.fiber });
  }

  return out;
}

export interface MacroAverage {
  macro: MacroKey;
  /** Mean grams across the logged days in the range. */
  average: number;
  goal: number | null;
}

const MACRO_KEYS: MacroKey[] = ["protein", "carbs", "fat", "fiber"];

/** Mean daily grams per macro against the configured goal, for bullet bars. */
export function macroAverages(
  foodDays: FoodDayMap,
  goals: FoodGoals,
  range: Range,
): MacroAverage[] {
  const logged = eachDay(range.from, range.to)
    .map((key) => foodDays[key])
    .filter(ateSomething);

  return MACRO_KEYS.map((macro) => {
    const values = logged.map((d) => dayTotals(d)[macro]);
    return {
      macro,
      average: values.length === 0 ? 0 : sum(values) / values.length,
      goal: goals[macro],
    };
  });
}

export interface NutritionKpis {
  /** Days in the range with any food logged. */
  daysLogged: number;
  daysInRange: number;
  avgKcal: number | null;
  avgProtein: number | null;
  avgWater: number | null;
  /** kg, most recent weigh-in in the range. */
  latestBw: number | null;
  /** kg change from the first to the last smoothed weight in the range. */
  bwChange: number | null;
  /** kg per week implied by that change. */
  bwPerWeek: number | null;
}

/**
 * Range summary. The bodyweight change is measured on the smoothed trend
 * rather than raw endpoints, so a salty Sunday cannot manufacture a "gain".
 */
export function nutritionKpis(
  foodDays: FoodDayMap,
  range: Range,
  trend: (number | null)[],
): NutritionKpis {
  const keys = eachDay(range.from, range.to);
  const logged = keys.map((k) => foodDays[k]).filter(ateSomething);

  const waters = keys.map((k) => foodDays[k]?.water ?? 0).filter((w) => w > 0);
  const weighIns = keys.map((k) => foodDays[k]?.bw).filter((b): b is number => b != null);

  // Measured between the first and last real weigh-ins, not across the whole
  // range: the trend is empty before the first and only held flat after the
  // last, so dividing by the range would spread two weeks of change over six
  // months and report a fraction of the real rate.
  const weighedAt = keys.flatMap((k, i) => (foodDays[k]?.bw != null ? [i] : []));
  const firstAt = weighedAt[0];
  const lastAt = weighedAt[weighedAt.length - 1];
  const first = firstAt === undefined ? null : (trend[firstAt] ?? null);
  const last = lastAt === undefined ? null : (trend[lastAt] ?? null);
  const change = first !== null && last !== null && lastAt > firstAt ? last - first : null;
  const weeks = lastAt === undefined ? 1 : Math.max(1, (lastAt - firstAt) / 7);

  const mean = (ns: number[]) => (ns.length === 0 ? null : sum(ns) / ns.length);

  return {
    daysLogged: logged.length,
    daysInRange: keys.length,
    avgKcal: mean(logged.map(dayKcal)),
    avgProtein: mean(logged.map((d) => dayTotals(d).protein)),
    avgWater: mean(waters),
    latestBw: weighIns.length > 0 ? weighIns[weighIns.length - 1] : null,
    bwChange: change,
    bwPerWeek: change === null ? null : change / weeks,
  };
}
