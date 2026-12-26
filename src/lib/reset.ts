import { IdbBackend } from "./idb.ts";
import { appStore, stashedUnder, STASH_PREFIX } from "./appStore.ts";
import { buildBackup, download } from "./backup.ts";
import { GENERATION, newGeneration, quarantineOf, sectionOf } from "./records.ts";
import type { Section, StoredRecord } from "./records.ts";
import { codecFor } from "./normalize.ts";
import { noteHandled, OLD_KEYS } from "./migrate.ts";

/**
 * Getting data out, and clearing it. Works on the raw records and needs nothing
 * else to run, since reading them the normal way may be what broke.
 */

export const SECTIONS: Record<Section, string> = {
  workouts: "Workouts",
  food: "Food, goals and pantry",
  exercises: "Your exercises and maxes",
};

/**
 * Saves everything to a file: what the database holds right now, whichever tab
 * saved it, with this tab's unsaved edits on top. False when the database could
 * not be read, so the file may not be complete.
 */
export async function saveBackup(): Promise<boolean> {
  const fresh: StoredRecord[] = [];
  const unreadable = new Map<string, unknown>();
  let complete = true;
  try {
    for (const record of await new IdbBackend().readAll()) {
      const original = quarantineOf(record);
      if (original) unreadable.set(original.id, original.value);
      if (record.id.startsWith("quarantine/")) unreadable.set(record.id, record.value);
      else fresh.push(record);
    }
  } catch {
    // The old keys, which every backup includes, may still have it.
    complete = false;
  }
  let records = new Map(fresh.map((r) => [r.id, r.value]));
  try {
    // This tab may have missed what another one saved, so what was just read
    // counts, with only the unsaved edits from here on top.
    records = complete
      ? appStore().overlay(fresh)
      : new Map(appStore().snapshot().map((r) => [r.id, r.value]));
    // Only when the database could not say: this tab may remember some that were cleared since.
    if (!complete) for (const { id, value } of appStore().unreadable()) unreadable.set(id, value);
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
async function clear(
  owns: (id: string) => boolean,
  notes: (latest: Map<string, StoredRecord>) => StoredRecord[],
  clearLocal: () => void,
): Promise<void> {
  try {
    await new IdbBackend().commit("all", (latest) => ({ remove: [...latest.keys()].filter(owns), put: notes(latest) }));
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
  const owns = (id: string) => codecFor(id) !== null && sectionOf(id) === section;
  const notes = (latest: Map<string, StoredRecord>) => [
    newGeneration(latest.get(GENERATION), [section]),
    noteHandled(latest, OLD_KEYS[section]),
  ];
  return clear(owns, notes, () => {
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
    (latest) => [newGeneration(latest.get(GENERATION))],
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
