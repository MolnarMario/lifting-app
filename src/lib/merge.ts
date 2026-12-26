import { isObject } from "./normalize.ts";

/**
 * Two ways of putting saved values together, both working on the shape of the
 * data rather than on what it means:
 *
 *   merge3  two tabs edited the same record; keep both sets of changes
 *   fillIn  older data arrives for a record that may already exist; keep what
 *           is there and add what is missing
 *
 * Lists are matched by entry id, never by position.
 */

/** Object keys, or entry ids inside a list, leading to a value. */
export type Path = string[];

export type OnConflict = (path: Path, kept: unknown, other: unknown) => void;

interface Entry {
  id: string;
}

const isEntryList = (v: unknown): v is Entry[] =>
  Array.isArray(v) && v.every((item) => isObject(item) && typeof item.id === "string");
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((item) => typeof item === "string");

/** Deep equality, with a missing key equal to an undefined one. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => same(a[key], b[key]));
  }
  return false;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Combines `mine` and `theirs`, two separate edits that both started from
 * `base`. Where both changed the same thing differently, mine is kept and the
 * conflict reported. Numbers under a `tallies` key are counts, so both changes
 * are added, identical ones included.
 */
export function merge3(
  base: unknown,
  mine: unknown,
  theirs: unknown,
  onConflict: OnConflict,
  tallies: ReadonlySet<string> = NONE,
  path: Path = [],
): unknown {
  if (same(base, theirs)) return mine;
  if (same(base, mine)) return theirs;

  if (typeof mine === "number" && typeof theirs === "number" && tallies.has(path[path.length - 1])) {
    return Math.max(0, theirs + mine - (typeof base === "number" ? base : 0));
  }

  // An empty list is both kinds at once, so the string test needs a real string.
  if (isEntryList(mine) && isEntryList(theirs)) {
    return mergeEntries(isEntryList(base) ? base : [], mine, theirs, onConflict, path);
  }
  if (isStringList(mine) && isStringList(theirs)) {
    const before = new Set(isStringList(base) ? base : []);
    const kept = theirs.filter((x) => mine.includes(x) || !before.has(x));
    return [...kept, ...mine.filter((x) => !before.has(x) && !kept.includes(x))];
  }
  if (isObject(mine) && isObject(theirs)) {
    const from = isObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge3(from[key], mine[key], theirs[key], onConflict, tallies, [...path, key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (same(mine, theirs)) return mine;
  onConflict(path, mine, theirs);
  return mine;
}

function mergeEntries(base: Entry[], mine: Entry[], theirs: Entry[], onConflict: OnConflict, path: Path): Entry[] {
  const from = new Map(base.map((e) => [e.id, e]));
  const ours = new Map(mine.map((e) => [e.id, e]));
  const other = new Map(theirs.map((e) => [e.id, e]));

  const pick = (id: string): Entry | undefined => {
    const b = from.get(id);
    const m = ours.get(id);
    const t = other.get(id);
    if (same(m, t) || same(b, t)) return m;
    if (same(b, m)) return t;
    // Changed on one side and deleted on the other: the entry survives, since a
    // deletion is easy to repeat and a lost set is not.
    if (m === undefined || t === undefined) return m ?? t;
    onConflict([...path, id], m, t);
    return m;
  };

  // Theirs sets the order unless only this side moved things around.
  const moved = !same(theirs.map((e) => e.id), base.map((e) => e.id));
  const order = moved ? [...theirs, ...mine] : [...mine, ...theirs];
  return [...new Set(order.map((e) => e.id))].map(pick).filter((e): e is Entry => e !== undefined);
}

const isBlank = (v: unknown) => v === undefined || v === null || v === "" || v === 0 || v === false;

/**
 * Adds `incoming` to `current` without changing anything `current` already
 * says. Running it twice gives the same result, which is what makes an
 * interrupted import safe to retry and easy to verify.
 */
export function fillIn(current: unknown, incoming: unknown, onConflict: OnConflict, path: Path = []): unknown {
  if (same(current, incoming) || isBlank(incoming)) return current;
  if (isBlank(current)) return incoming;

  if (isEntryList(current) && isEntryList(incoming)) {
    const have = new Map(current.map((e) => [e.id, e]));
    const missing = incoming.filter((e) => !have.has(e.id));
    for (const e of incoming) {
      const kept = have.get(e.id);
      if (kept && !same(kept, e)) onConflict([...path, e.id], kept, e);
    }
    // What is being brought in is the older half of the day.
    return missing.length === 0 ? current : [...missing, ...current];
  }
  if (isStringList(current) && isStringList(incoming)) return [...new Set([...current, ...incoming])];
  if (isObject(current) && isObject(incoming)) {
    const out: Record<string, unknown> = { ...current };
    for (const key of Object.keys(incoming)) {
      out[key] = fillIn(current[key], incoming[key], onConflict, [...path, key]);
    }
    return out;
  }

  onConflict(path, current, incoming);
  return current;
}

/** Replaces the value at a path; undefined removes it. Used to settle a conflict the other way. */
export function setAt(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) return next;
  const [head, ...rest] = path;

  if (Array.isArray(value)) {
    const items = value as Entry[];
    if (!items.some((e) => e.id === head)) return next === undefined || rest.length > 0 ? value : [...value, next];
    return items.map((e) => (e.id === head ? setAt(e, rest, next) : e)).filter((e) => e !== undefined);
  }
  return isObject(value) ? { ...value, [head]: setAt(value[head], rest, next) } : value;
}

/** The value at a path, or undefined when there is none any more. */
export function getAt(value: unknown, path: Path): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(value)) return getAt((value as Entry[]).find((e) => e.id === head), rest);
  return isObject(value) ? getAt(value[head], rest) : undefined;
}
