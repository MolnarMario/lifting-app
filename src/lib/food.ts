import { fromKg, slugify, uid } from "./format.ts";
import type { Unit } from "./types.ts";

export type FoodType = "solid" | "liquid";

/** Entry quantities are stored in grams (solids) or millilitres (liquids). */
export type QtyUnit = "g" | "ml" | "oz" | "floz";

export const FOOD_CATEGORIES = [
  "Vegetables & Roots",
  "Meat & Fish",
  "Dairy & Eggs",
  "Fruits",
  "Grains & Bread",
  "Fats & Condiments",
  "Beverages",
  "Nuts & Seeds",
  "Legumes",
  "Other",
] as const;

export type FoodCategory = (typeof FOOD_CATEGORIES)[number];

/** All macros are per 100 g / 100 ml. */
export interface Food {
  id: string;
  name: string;
  cat: string;
  type: FoodType;
  kcal: number;
  fat: number;
  carbs: number;
  fiber: number;
  protein: number;
}

/**
 * Logged portions snapshot the food's macros. Editing a pantry entry later must
 * not silently rewrite what yesterday's meal contained.
 */
export interface FoodEntry {
  id: string;
  foodId: string;
  name: string;
  type: FoodType;
  /** Always grams or millilitres, whatever unit was typed. */
  qty: number;
  /** The unit the user entered, kept so the entry reads back the way they wrote it. */
  unit: QtyUnit;
  kcal: number;
  fat: number;
  carbs: number;
  fiber: number;
  protein: number;
}

export interface FoodDay {
  entries: FoodEntry[];
  /** Millilitres. */
  water: number;
  /** Kilograms, canonical like the rest of the app. */
  bw: number | null;
  /** Cans of energy drink, counted separately so it is one tap not a food entry. */
  cans: number;
}

/** A 500 ml White Monster, per the original. Calories fold into the day. */
export const CAN_KCAL = 10;
export const CAN_ML = 500;

export interface FoodGoals {
  kcal: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
  water: number | null;
}

export const GRAMS_PER_OZ = 28.3495;
export const ML_PER_FLOZ = 29.5735;

export function emptyFoodDay(): FoodDay {
  return { entries: [], water: 0, bw: null, cans: 0 };
}

export function emptyGoals(): FoodGoals {
  return { kcal: null, protein: null, carbs: null, fat: null, fiber: null, water: null };
}

/** A logged portion of a food, carrying the food's macros as they are now. */
export function entryFor(food: Food, qty: number, unit: QtyUnit): FoodEntry {
  const { name, type, kcal, fat, carbs, fiber, protein } = food;
  return { id: uid(), foodId: food.id, name, type, qty, unit, kcal, fat, carbs, fiber, protein };
}

/** Converts a typed quantity into the canonical g/ml. */
export function toBaseQty(value: number, unit: QtyUnit): number {
  if (unit === "oz") return value * GRAMS_PER_OZ;
  if (unit === "floz") return value * ML_PER_FLOZ;
  return value;
}

/** Converts canonical g/ml back into the unit the entry was logged in. */
export function fromBaseQty(qty: number, unit: QtyUnit): number {
  if (unit === "oz") return qty / GRAMS_PER_OZ;
  if (unit === "floz") return qty / ML_PER_FLOZ;
  return qty;
}

export function unitLabel(unit: QtyUnit): string {
  return unit === "floz" ? "fl oz" : unit;
}

/** The unit toggle flips between metric and imperial for the food's own type. */
export function toggleUnit(unit: QtyUnit, type: FoodType): QtyUnit {
  if (type === "liquid") return unit === "ml" ? "floz" : "ml";
  return unit === "g" ? "oz" : "g";
}

export function baseUnitFor(type: FoodType): QtyUnit {
  return type === "liquid" ? "ml" : "g";
}

export interface Totals {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
}

export function totalsFor(entries: FoodEntry[]): Totals {
  return entries.reduce<Totals>(
    (sum, e) => {
      const factor = e.qty / 100;
      return {
        kcal: sum.kcal + e.kcal * factor,
        protein: sum.protein + e.protein * factor,
        carbs: sum.carbs + e.carbs * factor,
        fat: sum.fat + e.fat * factor,
        fiber: sum.fiber + e.fiber * factor,
      };
    },
    { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 },
  );
}

/**
 * A day's calories, cans included. Cans are logged as taps rather than food
 * entries, but their calories are still calories, so every view that totals a
 * day goes through here rather than through totalsFor alone.
 */
export function dayKcal(day: FoodDay): number {
  return dayTotals(day).kcal;
}

const totalsCache = new WeakMap<FoodDay, Totals>();

/**
 * Everything eaten in a day, cans included. Days are replaced rather than
 * changed, so each one is added up once however many charts ask.
 */
export function dayTotals(day: FoodDay): Totals {
  let totals = totalsCache.get(day);
  if (totals === undefined) {
    const eaten = totalsFor(day.entries);
    totals = { ...eaten, kcal: eaten.kcal + day.cans * CAN_KCAL };
    totalsCache.set(day, totals);
  }
  return totals;
}

/**
 * True once a day has food on it. Judged by what was logged, not by the calorie
 * total: a zero-calorie drink is still something the user wrote down.
 */
export function ateSomething(day: FoodDay | undefined): day is FoodDay {
  return !!day && (day.entries.length > 0 || day.cans > 0);
}

/** A day's food in words: "2140 kcal, 1.5 litres of water". Empty when there is none. */
export function summarizeDay(day: FoodDay | undefined, unit: Unit): string {
  if (!day) return "";
  return [
    ateSomething(day) ? `${Math.round(dayTotals(day).kcal)} kcal` : "",
    day.water > 0 ? `${num(day.water / 1000)} litres of water` : "",
    day.bw !== null ? `bodyweight ${num(fromKg(day.bw, unit))} ${unit}` : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
}

/** The pantry's own category for a food, with anything unrecognised filed under Other. */
export function categoryOf(food: Food): FoodCategory {
  return (FOOD_CATEGORIES as readonly string[]).includes(food.cat) ? (food.cat as FoodCategory) : "Other";
}

/** One decimal, trailing zero trimmed — 12.0 reads as 12, 12.5 stays 12.5. */
export function num(value: number): string {
  return Number(value.toFixed(1)).toString();
}

/** The pantry form and the label scanner both fill this in, as typed strings. */
export interface FoodDraft {
  name: string;
  cat: string;
  type: FoodType;
  kcal: string;
  protein: string;
  carbs: string;
  fat: string;
  fiber: string;
}

export type FoodDraftResult = { ok: true; food: Food } | { ok: false; error: string };

/** Blank, malformed and negative all mean the same thing here: nothing was entered. */
function numberOr0(raw: string): number {
  const value = Number(raw);
  return raw.trim() === "" || !Number.isFinite(value) || value < 0 ? 0 : value;
}

/**
 * Turns a typed draft into a pantry entry, or explains why it cannot. Shared so
 * that a scanned food is held to exactly the same rules as a hand-typed one.
 */
export function buildFood(draft: FoodDraft, pantry: Food[]): FoodDraftResult {
  const name = draft.name.trim();
  if (name === "") return { ok: false, error: "Give the food a name." };

  // Duplicates are judged by name. The id cannot decide it: folding diacritics
  // gives "fata" and "față" the same slug, and those are different words.
  if (pantry.some((f) => f.name.trim().toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: "A food with that name already exists." };
  }
  let id = slugFood(name);
  while (pantry.some((f) => f.id === id)) id = `${slugFood(name)}-${uid().slice(0, 4)}`;

  const kcal = Number(draft.kcal);
  if (draft.kcal.trim() === "" || !Number.isFinite(kcal) || kcal < 0) {
    return { ok: false, error: "Calories per 100 is required." };
  }

  return {
    ok: true,
    food: {
      id,
      name,
      cat: draft.cat,
      type: draft.type,
      kcal,
      protein: numberOr0(draft.protein),
      carbs: numberOr0(draft.carbs),
      fat: numberOr0(draft.fat),
      fiber: numberOr0(draft.fiber),
    },
  };
}

/**
 * A name with no letters or digits at all ("???") would slug to a bare "cf-",
 * and every such food would then share one id; those get a random suffix.
 */
export function slugFood(name: string): string {
  const slug = slugify(name);
  return "cf-" + (slug === "" ? uid() : slug);
}

/** Undoes a removal, unless the same food was added again. If only its id was taken since, it gets a new one. */
export function putFoodBack(foods: Food[], food: Food): Food[] {
  if (foods.some((f) => f.name.trim().toLowerCase() === food.name.trim().toLowerCase())) return foods;
  const taken = foods.some((f) => f.id === food.id);
  return [...foods, taken ? { ...food, id: `${food.id}-${uid().slice(0, 6)}` } : food];
}
