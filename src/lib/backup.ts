import { codecFor, isObject } from "./normalize.ts";
import { ORIGINAL_KEYS, readLocal } from "./migrate.ts";
import type { ReadRaw } from "./migrate.ts";
import { todayKey } from "./format.ts";

/**
 * A copy of everything, as one JSON file the user keeps.
 *
 * `records` is the live data and is what a restore reads. `originals` is the
 * untouched text of the old storage keys, and `unreadable` the records that
 * could only be read in part, exactly as they were saved. Neither is used by a
 * restore: they are there so that even something this version cannot read
 * leaves the device intact.
 */
export interface BackupFile {
  app: "ironlog";
  format: 1;
  savedAt: string;
  records: { id: string; value: unknown }[];
  originals: Record<string, string>;
  unreadable: { id: string; value: unknown }[];
}

export function buildBackup(
  records: BackupFile["records"],
  unreadable: BackupFile["unreadable"],
  read: ReadRaw = readLocal,
): BackupFile {
  const originals: Record<string, string> = {};
  for (const key of ORIGINAL_KEYS) {
    const raw = read(key);
    if (raw !== null) originals[key] = raw;
  }
  return { app: "ironlog", format: 1, savedAt: new Date().toISOString(), records, originals, unreadable };
}

export type ReadBackup =
  | {
      ok: true;
      records: BackupFile["records"];
      /** The store's notes about itself, such as which old data was already imported. */
      meta: Record<string, unknown>;
      originals: Record<string, string>;
      /** Records that were unreadable, in whole or in part. */
      skipped: number;
      savedAt: string;
    }
  | { ok: false; error: string };

/** Checks a file before anything is touched. Unknown records are counted, not guessed at. */
export function readBackup(text: string): ReadBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file is not a backup: it is not valid JSON." };
  }
  if (!isObject(raw) || raw.app !== "ironlog" || !Array.isArray(raw.records)) {
    return { ok: false, error: "That file is not an Ironlog backup." };
  }
  if (raw.format !== 1) {
    return { ok: false, error: "That backup was made by a newer version of Ironlog. Reload the app and try again." };
  }

  const records: BackupFile["records"] = [];
  const meta: Record<string, unknown> = {};
  let skipped = Array.isArray(raw.unreadable) ? raw.unreadable.length : 0;
  for (const item of raw.records) {
    if (!isObject(item) || typeof item.id !== "string") {
      skipped++;
      continue;
    }
    const codec = codecFor(item.id);
    if (codec !== null) {
      records.push({ id: item.id, value: item.value });
      if (!codec.intact(item.value)) skipped++;
    } else if (item.id.startsWith("meta/")) meta[item.id.slice(5)] = item.value;
    else skipped++;
  }
  const originals: Record<string, string> = {};
  for (const [key, value] of Object.entries(isObject(raw.originals) ? raw.originals : {})) {
    if (typeof value === "string") originals[key] = value;
  }
  return {
    ok: true,
    records,
    meta,
    originals,
    skipped,
    savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "",
  };
}

export function download(file: BackupFile): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `ironlog-backup-${todayKey()}.json`;
  link.click();
  // The download reads the URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
