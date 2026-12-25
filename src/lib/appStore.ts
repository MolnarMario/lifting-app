import { IdbBackend } from "./idb.ts";
import { RecordStore, UnavailableBackend, isStashedEdit } from "./records.ts";
import type { Channel, Stash } from "./records.ts";
import { copyForward } from "./migrate.ts";
import { uid } from "./format.ts";

/** The one store the app runs on, opened before the first render. */

let store: RecordStore | null = null;
let unreadable: string[] = [];

export function appStore(): RecordStore {
  if (store === null) throw new Error("The store was used before it was opened.");
  return store;
}

/** Old storage keys whose contents could not be parsed. They are left as they are. */
export function unreadableKeys(): string[] {
  return unreadable;
}

export const STASH_PREFIX = "ironlog-unsaved.v1.";

/**
 * Edits the database refused, kept in localStorage until it takes them. The two
 * have separate limits often enough for this to rescue a session.
 */
function localStash(): Stash {
  const own = STASH_PREFIX + uid();
  let inherited: string[] = [];
  return {
    load() {
      try {
        inherited = Object.keys(window.localStorage).filter((key) => key.startsWith(STASH_PREFIX));
        return inherited.flatMap((key) => {
          try {
            const edits: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
            return Array.isArray(edits) ? edits.filter(isStashedEdit) : [];
          } catch {
            return [];
          }
        });
      } catch {
        return [];
      }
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

async function open(): Promise<RecordStore> {
  const options = { stash: localStash(), channel: tabChannel() };
  try {
    return await RecordStore.open(await IdbBackend.open(), options);
  } catch (cause) {
    // No database at all. What the old keys hold is still shown, and edits go
    // to the stash.
    const reason = cause instanceof Error && cause.message !== "" ? cause.message : "The browser's database is unavailable.";
    return RecordStore.open(new UnavailableBackend(reason), options);
  }
}

export async function openAppStore(): Promise<void> {
  const opened = await open();
  store = opened;
  unreadable = copyForward(opened).damaged;

  window.addEventListener("pagehide", () => opened.stashPending());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") opened.stashPending();
    const { unsaved, copyFailed } = opened.getStatus();
    if (document.visibilityState === "visible" && (unsaved.length > 0 || copyFailed)) void opened.flush();
  });
  window.addEventListener("beforeunload", (event) => {
    if (opened.getStatus().unsaved.length > 0) event.preventDefault();
  });
}
