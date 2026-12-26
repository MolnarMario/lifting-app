import type { DayLog, Unit } from "./types.ts";

const KG_PER_LB = 0.45359237;

export function toKg(value: number, unit: Unit): number {
  return unit === "kg" ? value : value * KG_PER_LB;
}

export function fromKg(kg: number, unit: Unit): number {
  return unit === "kg" ? kg : kg / KG_PER_LB;
}

export function convert(value: number, from: Unit, to: Unit): number {
  if (from === to) return value;
  return fromKg(toKg(value, from), to);
}

export function roundWeight(value: number, unit: Unit): number {
  const step = unit === "kg" ? 0.5 : 1;
  return Math.round(value / step) * step;
}

/**
 * Weights are stored canonically in kg. Snap to 2dp before storing: finer than
 * any plate increment, and coarse enough that showing the value in lb (also 2dp)
 * and saving it back is lossless. Without this, re-saving an untouched set while
 * in lb walks the value — 100 kg becomes 99.9989738902.
 */
export function roundKg(kg: number): number {
  return Math.round(kg * 100) / 100;
}

export function formatWeight(value: number, unit: Unit): string {
  const decimals = unit === "kg" ? 1 : 0;
  return value.toFixed(decimals).replace(/\.0$/, "");
}

/** Epley estimate. Returns the weight itself for a single. */
export function estimate1RM(weight: number, reps: number): number {
  if (reps <= 1) return weight;
  return weight * (1 + reps / 30);
}

/** Minutes since midnight for an "HH:MM" value, or null when unparseable. */
export function parseTime(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Elapsed minutes from start to end, rolling past midnight when end < start. */
export function durationBetween(start: string, end: string): number | null {
  const a = parseTime(start);
  const b = parseTime(end);
  if (a === null || b === null) return null;
  return b >= a ? b - a : b + 24 * 60 - a;
}

/** A session's length in minutes: the one typed in, or else worked out from the clock times. */
export function sessionMinutes(day: Pick<DayLog, "manualDurationMin" | "sessionStart" | "sessionEnd">): number | null {
  return day.manualDurationMin ?? durationBetween(day.sessionStart, day.sessionEnd);
}

/**
 * The earliest date the app will go to. A date field reports a half-typed year
 * as the year 2 or 20, and a chart drawn from there to today would have
 * hundreds of thousands of days in it.
 */
const EARLIEST = "1970-01-01";

/** A real calendar date in a year someone could have trained in. */
export function isPlausibleDate(key: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && key >= EARLIEST && key < "2200" && dateKey(keyToDate(key)) === key;
}

export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function keyToDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayKey(): string {
  return dateKey(new Date());
}

export function addDays(key: string, delta: number): string {
  const d = keyToDate(key);
  d.setDate(d.getDate() + delta);
  return dateKey(d);
}

/** Calendar column heads. Weeks run Monday to Sunday everywhere in the app. */
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** One month laid out for a Monday-first grid, with null for the blanks before the 1st. */
export function monthGrid(year: number, month: number): (string | null)[] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;
  const total = new Date(year, month + 1, 0).getDate();
  return [
    ...new Array<null>(lead).fill(null),
    ...Array.from({ length: total }, (_, i) => dateKey(new Date(year, month, i + 1))),
  ];
}

const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function formatDateLong(key: string): string {
  const d = keyToDate(key);
  if (key === todayKey()) return `Today, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return `${WEEKDAY_LONG[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function formatDateShort(key: string, withYear = false): string {
  const d = keyToDate(key);
  const short = `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  return withYear ? `${short}, ${d.getFullYear()}` : short;
}

/** Short dates for a span, carrying the year only when the span covers more than one. */
export function dateLabeler(from: string, to: string): (key: string) => string {
  const withYear = from.slice(0, 4) !== to.slice(0, 4);
  return (key) => formatDateShort(key, withYear);
}

export function formatDuration(min: number): string {
  // Round the total first: rounding the remainder alone turns 119.6 into "1h 60m".
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/**
 * Screens a keystroke in a numeric text field. Returns the text to keep, with a
 * decimal comma turned into a point, or null to reject the keystroke.
 *
 * A phone set to a comma-decimal locale (Romanian, most of Europe) puts "," on
 * the decimal keypad, so refusing it leaves no way to type 12.5.
 */
export function decimalInput(raw: string): string | null {
  const text = raw.replace(",", ".");
  return text === "" || /^\d*\.?\d*$/.test(text) ? text : null;
}

/**
 * The id part of a name: lowercase ASCII words joined by hyphens. Diacritics
 * fold to their base letter first, so "Fandări" becomes "fandari" rather than
 * losing the "ă" and splitting the word in two.
 */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
