import { IdbBackend } from "./idb.ts";
import { appStore, stashedUnder, STASH_PREFIX } from "./appStore.ts";
import { buildBackup, download } from "./backup.ts";
import { quarantineOf } from "./records.ts";

/**
 * Getting data out, and clearing it, when the app itself will not run. Works on
 * the raw records, since reading them the normal way may be what broke.
 */

export const SECTIONS = {
  workouts: { label: "Workouts", owns: (id: string) => id.startsWith("workout/") },
  food: {
    label: "Food, goals and pantry",
    owns: (id: string) => id.startsWith("food/") || ["doc/goals", "doc/foods", "doc/removedFoods"].includes(id),
  },
  exercises: {
    label: "Your exercises and maxes",
    owns: (id: string) => ["doc/exercises", "doc/removedExercises", "doc/maxes"].includes(id),
  },
} as const;

export type Section = keyof typeof SECTIONS;

/** Saves everything to a file, including edits that were never written. False when the database could not be read. */
export async function rescueToFile(): Promise<boolean> {
  const records = new Map<string, unknown>();
  const unreadable = new Map<string, unknown>();
  let complete = true;
  try {
    for (const record of await new IdbBackend().readAll()) {
      const original = quarantineOf(record);
      if (original) unreadable.set(original.id, original.value);
      if (record.id.startsWith("quarantine/")) unreadable.set(record.id, record.value);
      else records.set(record.id, record.value);
    }
  } catch {
    // The old keys, which every backup includes, may still have it.
    complete = false;
  }
  try {
    for (const { id, value } of appStore().snapshot()) records.set(id, value);
    for (const { id, value } of appStore().unreadable()) unreadable.set(id, value);
  } catch {
    // Never opened; the raw records are what there is.
  }
  const list = (map: Map<string, unknown>) => [...map].map(([id, value]) => ({ id, value }));
  download(buildBackup(list(records), list(unreadable)));
  return complete;
}

/**
 * Clears the database first. Only once that has worked do the copies outside it
 * go, since until then they may be the only ones.
 */
async function clear(owns: (id: string) => boolean, clearLocal: () => void): Promise<void> {
  try {
    await new IdbBackend().commit("all", (latest) => ({ remove: [...latest.keys()].filter(owns) }));
  } catch (cause) {
    throw new Error(`Nothing was cleared: ${String(cause)}`);
  }
  try {
    appStore().forget(owns);
  } catch {
    // Never opened, so there is nothing in it to forget.
  }
  try {
    clearLocal();
  } catch (cause) {
    throw new Error(`The log was cleared, but not everything stored beside it: ${String(cause)}`);
  }
}

export function clearSection(section: Section): Promise<void> {
  const { owns } = SECTIONS[section];
  return clear(owns, () => {
    // Unsaved edits would otherwise bring the same data back on reload.
    for (const key of localKeys(STASH_PREFIX)) {
      const edits = stashedUnder(key).filter((e) => !owns(e.id));
      window.localStorage.setItem(key, JSON.stringify(edits));
    }
  });
}

/** Everything this app saved, old keys included. The original build's food journal and backup are not ours to delete. */
export function clearEverything(): Promise<void> {
  return clear(
    () => true,
    () => {
      for (const key of [...localKeys("ironlog."), ...localKeys(STASH_PREFIX)]) window.localStorage.removeItem(key);
    },
  );
}

function localKeys(prefix: string): string[] {
  try {
    return Object.keys(window.localStorage).filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}
