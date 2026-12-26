import { IdbBackend } from "./idb.ts";
import { RecordStore, isStashedEdit } from "./records.ts";
import type { Channel, Stash, StashedEdit } from "./records.ts";
import { planCopyForward } from "./migrate.ts";
import { uid } from "./format.ts";

/** The one store the app runs on, opened before the first render. */

let store: RecordStore | null = null;
let unreadable: string[] = [];

export function appStore(): RecordStore {
  if (store === null) throw new Error("The store was used before it was opened.");
  return store;
}

/** Old storage keys that could not be parsed, and records copied from them only in part. The keys are left as they are. */
export function unreadableKeys(): string[] {
  return unreadable;
}

export const STASH_PREFIX = "ironlog-unsaved.v1.";

export function stashedUnder(key: string): StashedEdit[] {
  try {
    const edits: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(edits) ? edits.filter(isStashedEdit) : [];
  } catch {
    return [];
  }
}

/** Resolves to true once this page holds the lock, or to false if another one does. It is let go when the page closes. */
function hold(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    navigator.locks
      .request(name, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        return lock === null ? undefined : new Promise(() => undefined);
      })
      .catch(() => resolve(true));
  });
}

/**
 * Edits the database refused, kept in localStorage until it takes them. The two
 * have separate limits often enough for this to rescue a session.
 *
 * Each tab keeps its own under its own key, and holds a lock of the same name
 * while it is open. Only a key nobody holds is an orphan to take over: the edits
 * of a tab that is still open are that tab's to save.
 */
function localStash(): Stash {
  const tab = uid();
  const own = STASH_PREFIX + tab;
  let inherited: string[] = [];

  return {
    tab,
    async take(late) {
      let keys: string[] = [];
      try {
        keys = Object.keys(window.localStorage).filter((key) => key.startsWith(STASH_PREFIX));
      } catch {
        return [];
      }
      // Only missing on browsers from before 2022, or without https.
      if (navigator.locks === undefined) {
        inherited = keys;
        return keys.flatMap(stashedUnder);
      }

      await hold(own);
      const free = await Promise.all(keys.map(hold));
      const watched = new Set([own, ...keys]);
      // Granted when that tab closes. A page being reloaded can still be letting
      // go of its own when the new one gets here.
      const watch = (key: string) => {
        navigator.locks
          .request(key, () => {
            const edits = stashedUnder(key);
            if (edits.length > 0) {
              inherited.push(key);
              late(edits);
            }
            return new Promise(() => undefined);
          })
          .catch(() => undefined);
      };
      keys.forEach((key, i) => (free[i] ? void inherited.push(key) : watch(key)));
      // A tab that was fine until now has put something aside.
      window.addEventListener("storage", ({ key, newValue }) => {
        if (key === null || newValue === null || !key.startsWith(STASH_PREFIX) || watched.has(key)) return;
        watched.add(key);
        watch(key);
      });
      return inherited.flatMap(stashedUnder);
    },
    save(edits) {
      try {
        if (edits.length > 0) window.localStorage.setItem(own, JSON.stringify(edits));
        else window.localStorage.removeItem(own);
        // Whatever an earlier session left is now either saved or in `own`.
        for (const key of inherited) window.localStorage.removeItem(key);
        inherited = [];
      } catch {
        // Full as well. The edits are still on screen, and the banner says so.
      }
    },
  };
}

function tabChannel(): Channel | undefined {
  if (typeof BroadcastChannel === "undefined") return undefined;
  const channel = new BroadcastChannel("ironlog.records");
  return {
    post: (ids) => channel.postMessage(ids),
    listen: (onChange) => {
      channel.onmessage = (event: MessageEvent<string[]>) => onChange(event.data);
    },
  };
}

export async function openAppStore(): Promise<void> {
  const opened = await RecordStore.open(new IdbBackend(), {
    stash: localStash(),
    channel: tabChannel(),
    copy: (getMeta) => {
      const { plan, damaged } = planCopyForward(getMeta);
      unreadable = damaged;
      return plan;
    },
  });
  store = opened;

  // Coming back to a page the browser had put away: its lock is gone, and its
  // unsaved edits may be another tab's by now.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
  });
  window.addEventListener("pagehide", () => opened.stashPending());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") opened.stashPending();
    if (document.visibilityState === "visible" && opened.getStatus().error !== null) void opened.flush();
  });
  window.addEventListener("beforeunload", (event) => {
    if (opened.getStatus().unsaved.length > 0) event.preventDefault();
  });
}
