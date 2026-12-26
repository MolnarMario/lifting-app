import { codecFor, isObject } from "./normalize.ts";
import type { DocKey, DocTypes } from "./normalize.ts";
import { fillIn, getAt, merge3, same, setAt } from "./merge.ts";
import type { Path } from "./merge.ts";
import { separateExercises, separateFoods } from "./library.ts";
import type { DayLog, Exercise } from "./types.ts";
import type { Food, FoodDay } from "./food.ts";
import { uid } from "./format.ts";

/**
 * The app's data, one record per thing that changes on its own: a workout day,
 * a food day, the goals, each library.
 *
 * Edits land in memory at once, so the interface never waits, and are written
 * in the background. Each write is a transaction that re-reads the latest
 * record first, so two tabs editing the same day both keep their changes. A
 * write that fails stays queued and visible; it is never quietly dropped.
 */

export interface StoredRecord {
  /** "workout/2026-10-01", "food/2026-10-01", "doc/goals", "meta/…", "quarantine/…". */
  id: string;
  /** Changes on every write. Random rather than counted, so a deleted and recreated record never looks unchanged. */
  rev: string;
  value: unknown;
  /** The latest edit each tab has saved into this record, so none is ever added twice. */
  seen?: Record<string, number>;
}

export interface Changes {
  put?: StoredRecord[];
  remove?: string[];
}

export interface Backend {
  readAll(): Promise<StoredRecord[]>;
  read(ids: string[]): Promise<StoredRecord[]>;
  /** Reads `ids`, or everything for "all", then writes what `plan` returns, all or nothing. Resolves once committed. */
  commit(ids: string[] | "all", plan: (latest: Map<string, StoredRecord>) => Changes): Promise<void>;
}

/** For tests. */
export class MemoryBackend implements Backend {
  records = new Map<string, StoredRecord>();
  /** Set to make the next writes fail the way a full disk does. */
  full = false;
  /** Set to make it unreachable, reads included. */
  down = false;
  commits = 0;

  async readAll() {
    if (this.down) throw new Error("The browser's database did not respond.");
    return structuredClone([...this.records.values()]);
  }

  async read(ids: string[]) {
    return structuredClone(ids.map((id) => this.records.get(id)).filter((r) => r !== undefined));
  }

  async commit(ids: string[] | "all", plan: (latest: Map<string, StoredRecord>) => Changes) {
    await Promise.resolve();
    if (this.down) throw new Error("The browser's database did not respond.");
    // Nothing is awaited from here on: like a real transaction, no other commit
    // gets in between the read and the write.
    const latest = new Map<string, StoredRecord>();
    for (const id of ids === "all" ? [...this.records.keys()] : ids) {
      const record = this.records.get(id);
      if (record) latest.set(id, structuredClone(record));
    }
    const { put = [], remove = [] } = plan(latest);
    if (this.full) throw new Error("QuotaExceededError");
    for (const id of remove) this.records.delete(id);
    for (const record of put) this.records.set(record.id, structuredClone(record));
    this.commits++;
  }
}

/** An edit that never reached the database, kept elsewhere until it does. */
export interface StashedEdit {
  id: string;
  base: unknown;
  value: unknown;
  /** Which tab made it, and that tab's number for it. */
  tab: string;
  edit: number;
  /** An earlier state of the same edit that was being written at the time, and may have been saved. */
  sent?: { edit: number; value: unknown };
  /** Which data it was made to; see GENERATION. Missing when the database had not been read. */
  generation?: string | null;
}

/** Somewhere other than the database to hold edits it refused. */
export interface Stash {
  /** Names this tab for as long as it is open. */
  tab: string;
  /**
   * Takes over what tabs that are gone left behind. A tab still open keeps its
   * own; should it close later, `late` gets what it left.
   */
  take(late: (edits: StashedEdit[]) => void): Promise<StashedEdit[]>;
  /** Replaces everything held for this tab, including what it took over. */
  save(edits: StashedEdit[]): void;
}

/** Older storage to bring over: for each record, what it held when last copied, if ever, and now. */
export interface CopyPlan {
  records: Map<string, { from: unknown; to: unknown }>;
  metaKey: string;
  /** Saved with the copied records, so the same data is never copied twice. */
  metaValue: unknown;
}

export interface Channel {
  post(ids: string[]): void;
  listen(onChange: (ids: string[]) => void): void;
}

export interface Conflict {
  /** Unique, for list keys. */
  key: string;
  recordId: string;
  path: Path;
  kept: unknown;
  other: unknown;
}

export interface StoreStatus {
  /** Records whose latest change is not saved, once a write has failed. */
  unsaved: string[];
  error: string | null;
  /** The database could not be read, so what is on screen may not be everything. */
  unopened: boolean;
  /** History read from the old storage that could not be copied to the new one. */
  copyFailed: boolean;
  conflicts: Conflict[];
  /** Records with parts that could not be read. The originals are kept. */
  damaged: string[];
  /** Goes up whenever what the store notes about itself, such as a finished import, may have changed. */
  notes: number;
}

interface Entry {
  /** The value and revision this tab last knew to be saved. */
  base: unknown;
  rev: string | null;
  seen: Record<string, number>;
  value: unknown;
  dirty: boolean;
  /** This tab's number for the latest edit in `value`. */
  edit: number;
  /** Edits taken over from tabs that are gone. Kept whole, as yet another tab may turn out to have saved one first. */
  inherited: StashedEdit[];
  /** `base` with the inherited edits applied: what this tab's own edits continue from. */
  after: unknown;
  /** The state now being written. */
  sent?: { edit: number; value: unknown };
  /** States put aside since `after`. Where tabs cannot tell whether another is still open, one may have saved them. */
  aside: { edit: number; value: unknown }[];
}

export type Kind = "workout" | "food" | "doc";

export interface Views {
  workout: Record<string, DayLog>;
  food: Record<string, FoodDay>;
  doc: DocTypes;
}

interface Options {
  stash?: Stash;
  channel?: Channel;
  /** Works out what older storage has that is not here yet, given the notes left by the last copy. */
  copy?: (getMeta: (key: string) => unknown) => CopyPlan | null;
}

export interface MergeResult {
  conflicts: { recordId: string; path: Path; kept: unknown; other: unknown }[];
}

/** The parts of the log that can be cleared on their own. */
export type Section = "workouts" | "food" | "exercises";

export function sectionOf(id: string): Section {
  if (id.startsWith("workout/")) return "workouts";
  return ["doc/exercises", "doc/removedExercises", "doc/maxes"].includes(id) ? "exercises" : "food";
}

/**
 * Holds a mark for each section that changes whenever the section is cleared or
 * everything is replaced. An edit still waiting in another tab at that point was
 * made to data the user chose to delete, and must not bring part of it back.
 */
export const GENERATION = "meta/generation";
type Generation = Partial<Record<Section, string>>;
const SECTIONS: Section[] = ["workouts", "food", "exercises"];

const generationIn = (record: StoredRecord | undefined): Generation =>
  isObject(record?.value) ? (record.value as Generation) : {};
/** Like `remaining`, for an edit this tab still holds itself. */
function ownRemaining(entry: Entry, seen: Record<string, number>, tab: string): { base: unknown } | null {
  const saved = seen[tab] ?? 0;
  // Not past what `base` already includes: nobody else has saved any of it.
  if (saved <= (entry.seen[tab] ?? 0)) return { base: entry.after };
  if (saved >= entry.edit) return null;
  return { base: entry.aside.filter((state) => state.edit <= saved).at(-1)?.value ?? entry.after };
}

const markFor = (generation: Generation, id: string) => generation[sectionOf(id)] ?? null;

/** The record that says these sections start afresh. */
export function newGeneration(before: StoredRecord | undefined, sections: Section[] = SECTIONS): StoredRecord {
  const value = { ...generationIn(before), ...Object.fromEntries(sections.map((s) => [s, uid()])) };
  return { id: GENERATION, rev: uid(), value };
}

/**
 * What is left to apply of an edit, given the record it goes on: null when it
 * was saved after all or belongs to cleared data, or the state it continues from.
 */
function remaining(edit: StashedEdit, seen: Record<string, number>, generation: Generation): { base: unknown } | null {
  if (edit.generation !== undefined && edit.generation !== markFor(generation, edit.id)) return null;
  const saved = seen[edit.tab] ?? 0;
  if (saved >= edit.edit) return null;
  // The write in flight when the tab closed may have landed. What is left is
  // then only the part typed after it.
  return { base: edit.sent && saved >= edit.sent.edit ? edit.sent.value : edit.base };
}

/** The data was saved, but could not be read back to check it. */
export class UncheckedError extends Error {}

const newEntry = (value: unknown, rev: string | null, seen: Record<string, number>): Entry => ({
  base: value, rev, seen, value, dirty: false, edit: 0, inherited: [], after: value, aside: [],
});

const kindOf = (id: string) => id.slice(0, id.indexOf("/")) as Kind;
const keyOf = (id: string) => id.slice(id.indexOf("/") + 1);

/** Tallies of a food day: 250 ml tapped in each of two tabs is 500 ml, not a disagreement. */
const TALLIES = new Set(["water", "cans"]);
const NONE = new Set<string>();

/** Merges two versions of one record. Conflicts are added to `found` when it is given. */
function combine(id: string, base: unknown, mine: unknown, theirs: unknown, found?: Conflict[]): unknown {
  return merge3(
    base,
    mine,
    theirs,
    (path, kept, other) => found?.push({ key: uid(), recordId: id, path, kept, other }),
    kindOf(id) === "food" ? TALLIES : NONE,
  );
}

/** Brings older storage's version of a record into the current one. */
function applyCopy(id: string, current: unknown, copy: { from: unknown; to: unknown }, found?: Conflict[]): unknown {
  const { normalize } = codecFor(id)!;
  const to = normalize(copy.to);
  return copy.from === undefined
    ? fillIn(current, to, () => undefined)
    : combine(id, normalize(copy.from), current, to, found);
}

const readValue = (id: string, record: StoredRecord | undefined): unknown =>
  record ? codecFor(id)!.normalize(record.value) : codecFor(id)!.empty();

/** Only edits stashed when a tab closed are ever looked up, so the last few tabs are plenty. */
function noteSeen(before: Record<string, number> | undefined, added: Record<string, number>): Record<string, number> {
  const others = Object.entries(before ?? {}).filter(([tab]) => !Object.hasOwn(added, tab));
  const kept = Object.entries(added).map(([tab, edit]): [string, number] => [tab, Math.max(edit, before?.[tab] ?? 0)]);
  return Object.fromEntries([...others, ...kept].slice(-12));
}

/** Records whose original text has to be kept because reading it drops something. */
export function quarantineOf(record: StoredRecord): StoredRecord | null {
  const codec = codecFor(record.id);
  if (codec === null || codec.intact(record.value)) return null;
  return { id: `quarantine/${record.id}/${record.rev}`, rev: record.rev, value: record.value };
}

export class RecordStore {
  private backend: Backend;
  private options: Options;
  private tab: string;
  private entries = new Map<string, Entry>();
  private meta = new Map<string, StoredRecord>();
  /** Raw text of whatever could not be fully read, by quarantine id. */
  private originals = new Map<string, unknown>();
  /** Shown already, but not written yet. */
  private copy: CopyPlan | null = null;
  /** Undefined until the database has been read. */
  private generation: Generation | undefined = undefined;
  /** False until the database has been read. Nothing is written before that. */
  private loaded = false;
  /** Edits left by earlier tabs, held here until they can be checked against the database. */
  private leftover: StashedEdit[] = [];
  private asked = false;
  private edits = 0;
  private views: Views = { workout: {}, food: {}, doc: {} as DocTypes };
  private listeners = new Map<string, Set<() => void>>();
  private status: StoreStatus = {
    unsaved: [], error: null, unopened: false, copyFailed: false, conflicts: [], damaged: [], notes: 0,
  };
  private failed = false;
  /** Database work runs one job at a time, so a reload never races a write's follow-up. */
  private queue: Promise<unknown> = Promise.resolve();
  private scheduled = false;

  private constructor(backend: Backend, options: Options) {
    this.backend = backend;
    this.options = options;
    this.tab = options.stash?.tab ?? uid();
  }

  /** Always gives a usable store. If the database will not open, it says so and tries again on the next write. */
  static async open(backend: Backend, options: Options = {}): Promise<RecordStore> {
    const store = new RecordStore(backend, options);
    // Listening before reading: a change landing in between is then reloaded
    // rather than missed.
    options.channel?.listen((ids) => void store.reload(ids));

    await store.enqueue(async () => {
      try {
        await store.load();
      } catch (cause) {
        store.showUnopened(cause);
      }
    });
    if (store.outstanding()) store.schedule();
    return store;
  }

  /** Reads everything, and puts any edits made in the meantime on top. */
  private async load(): Promise<void> {
    // Before reading: a tab that is gone can then have nothing still on its way in.
    if (!this.asked) {
      this.asked = true;
      this.leftover.push(...((await this.options.stash?.take((edits) => void this.takeLate(edits))) ?? []));
    }
    const records = await this.backend.readAll();

    const before = this.generation;
    this.generation = generationIn(records.find((r) => r.id === GENERATION));
    const kept = (id: string) => before === undefined || markFor(before, id) === markFor(this.generation!, id);
    const mine = [...this.entries].filter(([id, e]) => e.dirty && kept(id));
    this.entries.clear();
    this.meta.clear();
    this.originals.clear();
    this.status = { ...this.status, damaged: [] };
    for (const record of records) this.accept(record);
    this.planCopy();

    const conflicts: Conflict[] = [];
    this.replay(this.leftover.splice(0), conflicts);
    for (const [id, e] of mine) {
      const now = this.entryOf(id);
      const moved = this.rebase(id, e, now.seen, now.value, conflicts);
      this.entries.set(id, { ...now, ...moved, inherited: [...now.inherited, ...moved.inherited] });
    }
    this.loaded = true;
    // What was taken over is this tab's to hold now. Whatever of it had been
    // saved already goes for good: the record only remembers that for so long.
    if (this.stashed) this.stashDirty();
    this.rebuildViews();
    this.setStatus({
      unopened: false,
      notes: this.status.notes + 1,
      conflicts: [...this.status.conflicts.filter((c) => kept(c.recordId)), ...conflicts],
    });
  }

  /** Something was cleared or replaced from another tab. Reading again drops what was waiting here for it. */
  private async startOver(): Promise<void> {
    this.loaded = false;
    try {
      await this.load();
    } catch (cause) {
      this.fail(cause);
      return;
    }
    this.stashDirty();
    this.refreshStatus();
  }

  /** Without the database: what older storage holds, and any edits that were put aside. */
  private showUnopened(cause: unknown): void {
    this.planCopy();
    for (const edit of this.leftover) {
      const now = this.entryOf(edit.id);
      const value = combine(edit.id, edit.base, edit.value, now.value);
      this.entries.set(edit.id, { ...now, base: value, after: value, value });
    }
    this.rebuildViews();
    this.fail(cause);
  }

  /** What older storage has to add is shown at once, whether or not it can be written. */
  private planCopy(): void {
    this.copy = this.options.copy?.((key) => this.getMeta(key)) ?? null;
    for (const [id, change] of this.copy?.records ?? []) {
      const now = this.entryOf(id);
      const value = applyCopy(id, now.value, change);
      this.entries.set(id, { ...now, base: value, after: value, value });
    }
  }

  /** Moves what is not saved yet onto a newer version of the record, leaving out whatever that already has. */
  private rebase(id: string, entry: Entry, seen: Record<string, number>, theirs: unknown, found?: Conflict[]) {
    const { normalize } = codecFor(id)!;
    const inherited: StashedEdit[] = [];
    let after = theirs;
    for (const edit of entry.inherited) {
      const left = remaining(edit, seen, this.generation ?? {});
      if (left === null) continue;
      after = combine(id, normalize(left.base), normalize(edit.value), after, found);
      inherited.push(edit);
    }
    const own = ownRemaining(entry, seen, this.tab);
    const value = own ? combine(id, own.base, entry.value, after, found) : after;
    return { inherited, after, value, edit: entry.edit, dirty: inherited.length > 0 || own !== null, aside: [] };
  }

  private entryOf(id: string): Entry {
    const existing = this.entries.get(id);
    if (existing) return existing;
    const value = codecFor(id)!.empty();
    return newEntry(value, null, {});
  }

  private outstanding(): boolean {
    return this.copy !== null || [...this.entries.values()].some((e) => e.dirty);
  }

  // --- reading ---------------------------------------------------------------

  view<K extends Kind>(kind: K): Views[K] {
    return this.views[kind];
  }

  getMeta(key: string): unknown {
    return this.meta.get(key)?.value;
  }

  getStatus(): StoreStatus {
    return this.status;
  }

  subscribe(topic: Kind | "status", fn: () => void): () => void {
    const set = this.listeners.get(topic) ?? new Set();
    this.listeners.set(topic, set);
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  /** Everything currently on screen, saved or not. */
  snapshot(): { id: string; value: unknown }[] {
    return [...this.entries].map(([id, e]) => ({ id, value: e.value })).concat(
      [...this.meta.values()].map(({ id, value }) => ({ id, value })),
    );
  }

  /**
   * The records as just read from the database, with whatever this tab has not
   * saved yet put on top. For a tab that may have missed what others saved.
   */
  overlay(fresh: StoredRecord[]): Map<string, unknown> {
    const saved = new Map(fresh.map((r) => [r.id, r]));
    const out = new Map(fresh.map((r) => [r.id, r.value]));
    const pending = this.copy;
    const copying = pending !== null && saved.get(`meta/${pending.metaKey}`)?.rev === this.meta.get(pending.metaKey)?.rev;
    for (const [id, change] of copying ? pending.records : []) {
      out.set(id, applyCopy(id, readValue(id, saved.get(id)), change));
    }
    // Without its note, wherever this ends up would copy the same data again.
    if (copying) out.set(`meta/${pending.metaKey}`, pending.metaValue);
    const value = (id: string) => (out.has(id) ? codecFor(id)!.normalize(out.get(id)) : codecFor(id)!.empty());
    for (const edit of this.waiting()) {
      const left = remaining(edit, saved.get(edit.id)?.seen ?? {}, generationIn(saved.get(GENERATION)));
      if (left) out.set(edit.id, combine(edit.id, left.base, edit.value, value(edit.id)));
    }
    return out;
  }

  /** Exactly what was saved, for the records that could not be read in full. */
  unreadable(): { id: string; value: unknown }[] {
    return [...this.originals].map(([id, value]) => ({ id, value }));
  }

  // --- editing ---------------------------------------------------------------

  /**
   * Applies an edit. Edits made in the same turn are written in one
   * transaction, so a scanned food and the portion logged with it cannot be
   * saved one without the other.
   */
  update<T>(id: string, patch: (value: T) => T): void {
    if (codecFor(id) === null) throw new Error(`Unknown record: ${id}`);

    const entry = this.entryOf(id);
    const next = patch(entry.value as T);
    if (Object.is(next, entry.value)) return;

    this.entries.set(id, { ...entry, value: next, dirty: true, edit: ++this.edits });
    this.show(id);
    if (this.failed) {
      this.stashDirty();
      this.refreshStatus();
    }
    this.schedule();
  }

  /** Takes the other side of a conflict, or just dismisses it. */
  settle(conflict: Conflict, useOther: boolean): void {
    if (useOther) this.update(conflict.recordId, (value) => setAt(value, conflict.path, conflict.other));
    this.setStatus({ conflicts: this.status.conflicts.filter((c) => c.key !== conflict.key) });
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => void this.flush());
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Writes everything outstanding. True when nothing is left unsaved. */
  flush(): Promise<boolean> {
    return this.enqueue(async () => {
      this.scheduled = false;
      if (!this.loaded) {
        try {
          await this.load();
        } catch (cause) {
          this.fail(cause);
          return false;
        }
      }
      // Typing during a write leaves more to save; go round until it settles.
      while (this.outstanding()) if (!(await this.writeDirty())) return false;
      this.recovered();
      return true;
    });
  }

  private fail(cause: unknown): void {
    this.failed = true;
    this.stashDirty();
    this.refreshStatus(cause instanceof Error && cause.message !== "" ? cause.message : String(cause));
  }

  private recovered(): void {
    if (this.stashed) this.stashDirty();
    if (!this.failed) return;
    this.failed = false;
    this.refreshStatus();
  }

  private async writeDirty(): Promise<boolean> {
    const copy = this.copy;
    const metaId = copy === null ? null : `meta/${copy.metaKey}`;
    const metaRev = copy === null ? null : (this.meta.get(copy.metaKey)?.rev ?? null);

    const mine = new Map<string, Entry>();
    for (const [id, e] of this.entries) {
      if (!e.dirty) continue;
      this.entries.set(id, { ...e, sent: { edit: e.edit, value: e.value } });
      mine.set(id, e);
    }
    const ids = [...new Set([...mine.keys(), ...(copy?.records.keys() ?? [])])];
    const before = new Map(ids.map((id) => [id, this.entries.get(id)?.value]));

    /** What each record holds once this is committed. */
    const after = new Map<string, StoredRecord>();
    let written: string[] = [];
    let meta: StoredRecord | undefined;
    let conflicts: Conflict[] = [];
    let replaced = false;

    try {
      await this.backend.commit([...ids, GENERATION, ...(metaId === null ? [] : [metaId])], (latest) => {
        // A transaction may be planned again; start clean each time.
        after.clear();
        conflicts = [];
        replaced = !same(generationIn(latest.get(GENERATION)), this.generation);
        if (replaced) return {};
        const put: StoredRecord[] = [];
        meta = metaId === null ? undefined : latest.get(metaId);
        // Another tab may have copied the same data since. Its copy counts, not a second one.
        const copying = copy !== null && (meta?.rev ?? null) === metaRev;

        for (const id of ids) {
          const record = latest.get(id);
          const saved = readValue(id, record);
          const change = copying ? copy.records.get(id) : undefined;
          let value = change ? applyCopy(id, saved, change, conflicts) : saved;
          const own = mine.get(id);
          if (own) value = this.rebase(id, own, record?.seen ?? {}, value, conflicts).value;
          if (record ? same(value, saved) : change === undefined && !own) {
            if (record) after.set(id, { ...record, value: saved });
            continue;
          }

          const original = record && quarantineOf(record);
          if (original) put.push(original);
          const marks = own && { ...Object.fromEntries(own.inherited.map((e) => [e.tab, e.edit])), [this.tab]: own.edit };
          const seen = marks ? noteSeen(record?.seen, marks) : (record?.seen ?? {});
          const next = { id, rev: uid(), value, seen };
          after.set(id, next);
          put.push(next);
        }
        if (copying) put.push((meta = { id: metaId!, rev: uid(), value: copy.metaValue }));
        written = put.map((r) => r.id);
        return { put };
      });
    } catch (cause) {
      for (const id of mine.keys()) this.entries.set(id, { ...this.entries.get(id)!, sent: undefined });
      this.fail(cause);
      return false;
    }

    if (replaced) {
      await this.startOver();
      return this.loaded;
    }

    if (meta) this.meta.set(meta.id.slice(5), meta);
    this.copy = null;
    for (const id of ids) {
      const record = after.get(id);
      const now = this.entries.get(id);
      const base = record?.value ?? codecFor(id)!.empty();
      const untouched = now === undefined || now.value === before.get(id);
      if (untouched && !record) this.entries.delete(id);
      else {
        this.entries.set(id, {
          ...newEntry(base, record?.rev ?? null, record?.seen ?? {}),
          value: untouched ? base : combine(id, before.get(id), now.value, base, conflicts),
          dirty: !untouched,
          edit: now?.edit ?? 0,
        });
      }
      if (copy === null && this.entries.get(id)?.value !== now?.value) this.show(id);
    }
    if (copy !== null) this.rebuildViews();

    this.recovered();
    if (conflicts.length > 0) this.setStatus({ conflicts: [...this.status.conflicts, ...conflicts] });
    this.options.channel?.post(written);
    return true;
  }

  // --- other tabs ------------------------------------------------------------

  /** Another tab saved these records; pick up its version. */
  reload(ids: string[]): Promise<void> {
    return this.enqueue(() => this.refresh(ids));
  }

  private async refresh(ids: string[]): Promise<void> {
    if (!this.loaded) return;
    let records: StoredRecord[];
    try {
      records = await this.backend.read(ids);
    } catch {
      // Still consistent: the next write merges with whatever is there.
      return;
    }
    const found = new Map(records.map((r) => [r.id, r]));
    if (found.has(GENERATION) && !same(generationIn(found.get(GENERATION)), this.generation)) {
      await this.startOver();
      return;
    }
    const conflicts: Conflict[] = [];

    for (const record of records) {
      if (codecFor(record.id) !== null) continue;
      // The other tab has done the copying this one was still to do.
      if (this.copy !== null && record.id === `meta/${this.copy.metaKey}`) this.copy = null;
      this.accept(record);
      this.noteChanged();
    }
    for (const id of ids) {
      if (codecFor(id) === null) continue;
      const record = found.get(id);
      const entry = this.entryOf(id);
      if ((record?.rev ?? null) === entry.rev) continue;
      if (record) this.keepOriginal(record);

      const saved = readValue(id, record);
      const change = this.copy?.records.get(id);
      const theirs = change ? applyCopy(id, saved, change) : saved;
      const moved = entry.dirty ? this.rebase(id, entry, record?.seen ?? {}, theirs, conflicts) : null;
      if (!record && !moved?.dirty && !change) this.entries.delete(id);
      else this.entries.set(id, { ...newEntry(theirs, record?.rev ?? null, record?.seen ?? {}), ...moved });
      this.show(id);
    }
    if (conflicts.length > 0) this.setStatus({ conflicts: [...this.status.conflicts, ...conflicts] });
  }

  // --- bringing data in ------------------------------------------------------

  /**
   * Adds older data to what is here, keeping what is here wherever the two
   * disagree. All or nothing, and read back before it is reported as done.
   */
  async mergeIn(records: { id: string; value: unknown }[]): Promise<MergeResult> {
    const given = new Map<string, unknown>();
    for (const { id, value } of records) {
      const codec = codecFor(id);
      if (codec !== null) given.set(id, codec.normalize(value));
    }
    if (!(await this.flush())) throw new Error(this.status.error ?? "Earlier changes are not saved yet.");

    let conflicts: MergeResult["conflicts"] = [];
    let incoming = given;
    await this.enqueue(() =>
      this.backend.commit("all", (latest) => {
        conflicts = [];
        const put: StoredRecord[] = [];
        const days = [...latest.values()].filter((r) => r.id.startsWith("workout/") && codecFor(r.id) !== null);
        incoming = separateExercises(
          separateFoods(given, readValue("doc/foods", latest.get("doc/foods")) as Food[]),
          readValue("doc/exercises", latest.get("doc/exercises")) as Exercise[],
          days.flatMap((r) => (readValue(r.id, r) as DayLog).sets),
        );
        for (const [id, value] of incoming) {
          const record = latest.get(id);
          const current = readValue(id, record);
          const next = fillIn(current, value, (path, kept, other) => conflicts.push({ recordId: id, path, kept, other }));
          const original = record && quarantineOf(record);
          if (original) put.push(original);
          if (!record || !same(current, next)) put.push({ id, rev: uid(), value: next, seen: record?.seen });
        }
        return { put };
      }),
    );

    this.options.channel?.post([...incoming.keys()]);
    try {
      await this.verify(incoming);
    } catch (cause) {
      // It is in the database, whatever this tab can see of it. Read everything
      // again as soon as that works.
      this.loaded = false;
      this.fail(cause);
      throw new UncheckedError(this.status.error ?? "");
    }
    await this.reload([...incoming.keys()]);
    return { conflicts };
  }

  /** Adding the same data again must change nothing; if it would, something did not land. */
  private async verify(incoming: Map<string, unknown>): Promise<void> {
    const saved = new Map((await this.backend.read([...incoming.keys()])).map((r) => [r.id, r]));
    for (const [id, value] of incoming) {
      const current = readValue(id, saved.get(id));
      if (!saved.has(id) || !same(fillIn(current, value, () => undefined), current)) {
        throw new Error("The saved copy does not match what was imported.");
      }
    }
  }

  /** Records a fact about the store itself, such as a finished import. */
  async writeMeta(key: string, value: unknown): Promise<void> {
    const record = { id: `meta/${key}`, rev: uid(), value };
    await this.enqueue(() => this.backend.commit([], () => ({ put: [record] })));
    this.meta.set(key, record);
    this.noteChanged();
    this.options.channel?.post([record.id]);
  }

  /** For whoever shows something that depends on the notes, or on the older storage beside them. */
  noteChanged(): void {
    this.setStatus({ notes: this.status.notes + 1 });
  }

  /** Swaps everything for the given records, in one transaction. */
  async replaceAll(records: { id: string; value: unknown }[]): Promise<void> {
    const given = new Map<string, unknown>();
    for (const { id, value } of records) {
      const codec = codecFor(id);
      if (codec !== null) given.set(id, codec.normalize(value));
    }

    await this.enqueue(async () => {
      let put: StoredRecord[] = [];
      let changed: string[] = [];
      let generation: StoredRecord | undefined;
      // Everything is looked up in the transaction itself: this tab may not have
      // heard yet of a day another one just saved.
      await this.backend.commit("all", (latest) => {
        const old = [...latest.values()].filter((r) => codecFor(r.id) !== null);
        const remove = old.map((r) => r.id).filter((id) => !given.has(id));
        put = [...given].map(([id, value]) => ({ id, rev: uid(), value, seen: latest.get(id)?.seen }));
        changed = [...given.keys(), ...remove];
        const extra = old.map(quarantineOf).filter((r) => r !== null);
        extra.push((generation = newGeneration(latest.get(GENERATION))));
        // Older storage counts as replaced too, or the next start would copy it in.
        if (this.copy) extra.push({ id: `meta/${this.copy.metaKey}`, rev: uid(), value: this.copy.metaValue });
        return { put: [...put, ...extra], remove };
      });

      // Whatever was waiting to be saved belonged to the data just replaced.
      this.entries.clear();
      if (this.loaded) this.generation = generationIn(generation);
      this.copy = null;
      this.leftover = [];
      this.failed = false;
      this.stashDirty();
      this.setStatus({ conflicts: [], damaged: [] });
      for (const record of put) this.accept(record);
      this.rebuildViews();
      this.refreshStatus();
      this.options.channel?.post([...changed, GENERATION]);
    });
    // Its notes, such as what was already imported, are still to be read.
    if (!this.loaded) await this.flush();
  }

  // --- internals -------------------------------------------------------------

  private accept(record: StoredRecord): void {
    this.keepOriginal(record);
    if (record.id.startsWith("meta/")) {
      this.meta.set(record.id.slice(5), record);
      return;
    }
    if (codecFor(record.id) === null) return;
    const value = readValue(record.id, record);
    this.entries.set(record.id, newEntry(value, record.rev, record.seen ?? {}));
  }

  private keepOriginal(record: StoredRecord): void {
    if (record.id.startsWith("quarantine/")) this.originals.set(record.id, record.value);
    const original = quarantineOf(record);
    if (original === null) return;
    this.originals.set(original.id, original.value);
    if (!this.status.damaged.includes(record.id)) this.setStatus({ damaged: [...this.status.damaged, record.id] });
  }

  /** True while the stash holds something, so a clean save knows to empty it. */
  private stashed = false;

  /** Puts edits other tabs left behind on top of what is saved, unless they were saved after all. */
  private replay(edits: StashedEdit[], conflicts: Conflict[]): void {
    if (edits.length > 0) this.stashed = true;
    for (const edit of edits) {
      const { normalize } = codecFor(edit.id)!;
      const entry = this.entryOf(edit.id);
      const left = remaining(edit, entry.seen, this.generation ?? {});
      if (left === null || entry.inherited.some((e) => e.tab === edit.tab && e.edit >= edit.edit)) continue;
      const onto = (value: unknown, found?: Conflict[]) =>
        combine(edit.id, normalize(left.base), normalize(edit.value), value, found);
      const after = onto(entry.after);
      this.entries.set(edit.id, {
        ...entry,
        after,
        value: onto(entry.value, conflicts),
        dirty: true,
        inherited: [...entry.inherited, edit],
      });
    }
  }

  /** A tab that was open when this one started has closed, leaving edits behind. */
  private async takeLate(edits: StashedEdit[]): Promise<void> {
    await this.enqueue(async () => {
      if (!this.loaded) {
        this.leftover.push(...edits);
        this.stashed = true;
        return;
      }
      await this.refresh([...new Set(edits.map((e) => e.id)), GENERATION]);
      const conflicts: Conflict[] = [];
      this.replay(edits, conflicts);
      this.stashDirty();
      for (const { id } of edits) if (this.entries.has(id)) this.show(id);
      if (conflicts.length > 0) this.setStatus({ conflicts: [...this.status.conflicts, ...conflicts] });
    });
    this.schedule();
  }

  /**
   * Called as the page goes away. A write takes a few milliseconds the page may
   * not have, so anything outstanding is also put where the next visit looks.
   */
  stashPending(): void {
    if ([...this.entries.values()].some((e) => e.dirty)) this.stashDirty();
  }

  /** Drops unsaved edits to records that were just cleared, so they cannot bring them back, here or in other tabs. */
  forget(owns: (id: string) => boolean): void {
    for (const [id, e] of this.entries) if (owns(id)) this.entries.set(id, { ...e, dirty: false, inherited: [] });
    this.leftover = this.leftover.filter((e) => !owns(e.id));
    this.stashDirty();
    this.options.channel?.post([GENERATION]);
  }

  /** Every edit not saved yet, in the form it is put aside in. */
  private waiting(): StashedEdit[] {
    const mine = [...this.entries].filter(([, e]) => e.dirty);
    return [
      ...this.leftover,
      ...mine.flatMap(([id, { inherited, after, value, edit, sent }]) => {
        const generation = this.generation && markFor(this.generation, id);
        const own = { id, base: after, value, tab: this.tab, edit, sent, generation };
        // Back to how it was, but not if something else is on its way in: should
        // that land, this is what undoes it.
        const nothing = same(after, value) && (sent === undefined || same(sent.value, value));
        return nothing ? inherited : [...inherited, own];
      }),
    ];
  }

  private stashDirty(): void {
    const edits = this.waiting();
    for (const [id, e] of this.entries) {
      if (e.dirty && e.aside.at(-1)?.edit !== e.edit) {
        this.entries.set(id, { ...e, aside: [...e.aside, { edit: e.edit, value: e.value }] });
      }
    }
    this.options.stash?.save(edits);
    this.stashed = edits.length > 0;
  }

  private show(id: string): void {
    const kind = kindOf(id);
    const key = keyOf(id);
    const entry = this.entries.get(id);
    const view = { ...(this.views[kind] as Record<string, unknown>) };
    if (entry) view[key] = entry.value;
    else if (kind === "doc") view[key] = codecFor(id)!.empty();
    else delete view[key];
    this.views = { ...this.views, [kind]: view };
    if (this.status.conflicts.some((c) => c.recordId === id)) this.setStatus({ conflicts: this.status.conflicts });
    this.notify(kind);
  }

  private rebuildViews(): void {
    const next: Record<Kind, Record<string, unknown>> = { workout: {}, food: {}, doc: {} };
    for (const key of ["goals", "foods", "removedFoods", "exercises", "removedExercises", "maxes"] satisfies DocKey[]) {
      next.doc[key] = codecFor(`doc/${key}`)!.empty();
    }
    for (const [id, entry] of this.entries) next[kindOf(id)][keyOf(id)] = entry.value;
    this.views = next as unknown as Views;
    for (const kind of ["workout", "food", "doc"] as const) this.notify(kind);
  }

  private refreshStatus(error?: string): void {
    const dirty = [...this.entries].filter(([, e]) => e.dirty).map(([id]) => id);
    this.setStatus({
      unsaved: this.failed ? [...new Set([...this.leftover.map((e) => e.id), ...dirty])] : [],
      copyFailed: this.failed && this.copy !== null,
      unopened: !this.loaded,
      error: this.failed ? (error ?? this.status.error) : null,
    });
  }

  /** A conflict offers what is there now, not what was when it arose. It is over once that is gone or both sides agree. */
  private current(conflict: Conflict): Conflict[] {
    const kept = getAt(this.entries.get(conflict.recordId)?.value, conflict.path);
    if (kept === undefined || same(kept, conflict.other)) return [];
    return [same(kept, conflict.kept) ? conflict : { ...conflict, kept }];
  }

  private setStatus(patch: Partial<StoreStatus>): void {
    this.status = { ...this.status, ...patch };
    if (patch.conflicts) this.status.conflicts = patch.conflicts.flatMap((c) => this.current(c));
    this.notify("status");
  }

  private notify(topic: string): void {
    this.listeners.get(topic)?.forEach((fn) => fn());
  }
}

export function isStashedEdit(raw: unknown): raw is StashedEdit {
  return isObject(raw) && typeof raw.id === "string" && codecFor(raw.id) !== null &&
    typeof raw.tab === "string" && typeof raw.edit === "number";
}
