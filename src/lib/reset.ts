import { IdbBackend } from "./idb.ts";
import { appStore, STASH_PREFIX } from "./appStore.ts";
import { buildBackup, download } from "./backup.ts";
import type { BackupFile } from "./backup.ts";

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

/** Saves everything to a file, including edits that were never written. */
export async function rescueToFile(): Promise<void> {
  const records = new Map<string, BackupFile["records"][number]>();
  try {
    for (const { id, value } of await (await IdbBackend.open()).readAll()) records.set(id, { id, value });
  } catch {
    // The old keys, added below, may still have it.
  }
  try {
    for (const record of appStore().snapshot()) records.set(record.id, record);
  } catch {
    // Never opened; the raw records are what there is.
  }
  download(buildBackup([...records.values()]));
}

export async function clearSection(section: Section): Promise<void> {
  const { owns } = SECTIONS[section];
  const backend = await IdbBackend.open();
  const remove = (await backend.readAll()).map((r) => r.id).filter(owns);
  await backend.commit([], () => ({ remove }));

  // Unsaved edits would otherwise bring the same data back on reload.
  for (const key of localKeys(STASH_PREFIX)) {
    const edits = JSON.parse(window.localStorage.getItem(key) ?? "[]") as { id: string }[];
    window.localStorage.setItem(key, JSON.stringify(edits.filter((e) => !owns(e.id))));
  }
}

/** Everything this app saved, old keys included. The original build's food journal and backup are not ours to delete. */
export async function clearEverything(): Promise<void> {
  for (const key of [...localKeys("ironlog."), ...localKeys(STASH_PREFIX)]) window.localStorage.removeItem(key);
  const backend = await IdbBackend.open();
  const remove = (await backend.readAll()).map((r) => r.id);
  await backend.commit([], () => ({ remove }));
}

function localKeys(prefix: string): string[] {
  try {
    return Object.keys(window.localStorage).filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}
