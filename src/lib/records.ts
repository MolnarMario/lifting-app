import { codecFor, isObject } from "./normalize.ts";
import type { DocKey, DocTypes } from "./normalize.ts";
import { fillIn, merge3, same, setAt } from "./merge.ts";
import type { Path } from "./merge.ts";
import type { DayLog } from "./types.ts";
import type { FoodDay } from "./food.ts";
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
}

export interface Changes {
  put?: StoredRecord[];
  remove?: string[];
}

export interface Backend {
  readAll(): Promise<StoredRecord[]>;
  read(ids: string[]): Promise<StoredRecord[]>;
  /** Reads `ids`, then writes what `plan` returns, all or nothing. Resolves once committed. */
  commit(ids: string[], plan: (latest: Map<string, StoredRecord>) => Changes): Promise<void>;
}

/** For tests. */
export class MemoryBackend implements Backend {
  records = new Map<string, StoredRecord>();
  /** Set to make the next writes fail the way a full disk does. */
  full = false;
  commits = 0;

  async readAll() {
    return structuredClone([...this.records.values()]);
  }

  async read(ids: string[]) {
    return structuredClone(ids.map((id) => this.records.get(id)).filter((r) => r !== undefined));
  }

  async commit(ids: string[], plan: (latest: Map<string, StoredRecord>) => Changes) {
    await Promise.resolve();
    // Nothing is awaited from here on: like a real transaction, no other commit
    // gets in between the read and the write.
    const latest = new Map<string, StoredRecord>();
    for (const id of ids) {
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

/** Stands in when the browser offers no database: nothing to read, and no write succeeds. */
export class UnavailableBackend implements Backend {
  private reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  async readAll(): Promise<StoredRecord[]> {
    return [];
  }
  async read(): Promise<StoredRecord[]> {
    return [];
  }
  async commit(): Promise<void> {
    throw new Error(this.reason);
  }
}

/** An edit that never reached the database, kept elsewhere until it does. */
export interface StashedEdit {
  id: string;
  base: unknown;
  value: unknown;
}

/** Somewhere other than the database to hold edits it refused. */
export interface Stash {
  load(): StashedEdit[];
  save(edits: StashedEdit[]): void;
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
  /** History read from the old storage that could not be copied to the new one. */
  copyFailed: boolean;
  conflicts: Conflict[];
  /** Records with parts that could not be read. The originals are kept. */
  damaged: string[];
}

interface Entry {
  /** The value and revision this tab last knew to be saved. */
  base: unknown;
  rev: string | null;
  value: unknown;
  dirty: boolean;
  /** Copied from the old storage rather than typed, so losing it loses nothing. */
  copied: boolean;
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
}

export interface MergeResult {
  conflicts: { recordId: string; path: Path; kept: unknown; other: unknown }[];
}

const kindOf = (id: string) => id.slice(0, id.indexOf("/")) as Kind;
const keyOf = (id: string) => id.slice(id.indexOf("/") + 1);

export class RecordStore {
  private backend: Backend;
  private stash: Stash | undefined;
  private channel: Channel | undefined;
  private entries = new Map<string, Entry>();
  private meta = new Map<string, unknown>();
  /** Written together with the copied records they describe. */
  private pendingMeta: StoredRecord[] = [];
  private views: Views = { workout: {}, food: {}, doc: {} as DocTypes };
  private listeners = new Map<string, Set<() => void>>();
  private status: StoreStatus = { unsaved: [], error: null, copyFailed: false, conflicts: [], damaged: [] };
  private failed = false;
  /** Database work runs one job at a time, so a reload never races a write's follow-up. */
  private queue: Promise<unknown> = Promise.resolve();
  private scheduled = false;

  private constructor(backend: Backend, options: Options) {
    this.backend = backend;
    this.stash = options.stash;
    this.channel = options.channel;
  }

  static async open(backend: Backend, options: Options = {}): Promise<RecordStore> {
    const store = new RecordStore(backend, options);
    // Listening before reading: a change landing in between is then reloaded
    // rather than missed.
    options.channel?.listen((ids) => void store.reload(ids));

    for (const record of await backend.readAll()) store.accept(record);
    store.rebuildViews();
    store.replayStash();
    return store;
  }

  // --- reading ---------------------------------------------------------------

  view<K extends Kind>(kind: K): Views[K] {
    return this.views[kind];
  }

  getMeta(key: string): unknown {
    return this.meta.get(key);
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
      [...this.meta].map(([key, value]) => ({ id: `meta/${key}`, value })),
    );
  }

  // --- editing ---------------------------------------------------------------

  /**
   * Applies an edit. Edits made in the same turn are written in one
   * transaction, so a scanned food and the portion logged with it cannot be
   * saved one without the other.
   */
  update<T>(id: string, patch: (value: T) => T): void {
    const codec = codecFor(id);
    if (codec === null) throw new Error(`Unknown record: ${id}`);

    const entry = this.entries.get(id) ?? { base: undefined, rev: null, value: codec.empty(), dirty: false, copied: false };
    const next = patch(entry.value as T);
    if (Object.is(next, entry.value)) return;

    this.entries.set(id, { ...entry, value: next, dirty: true, copied: false });
    this.show(id);
    if (this.failed) this.refreshStatus();
    this.schedule();
  }

  /** Takes the other side of a conflict, or just dismisses it. */
  settle(conflict: Conflict, useOther: boolean): void {
    if (useOther) this.update(conflict.recordId, (value) => setAt(value, conflict.path, conflict.other));
    this.setStatus({ conflicts: this.status.conflicts.filter((c) => c !== conflict) });
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.flush();
    });
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Writes everything outstanding. True when nothing is left unsaved. */
  flush(): Promise<boolean> {
    return this.enqueue(async () => {
      // Typing during a write leaves more to save; go round until it settles.
      while ([...this.entries.values()].some((e) => e.dirty) || this.pendingMeta.length > 0) {
        if (!(await this.writeDirty())) return false;
      }
      return true;
    });
  }

  private async writeDirty(): Promise<boolean> {
    const batch = [...this.entries].filter(([, e]) => e.dirty);
    const meta = this.pendingMeta;
    const written = new Map<string, StoredRecord>();
    let conflicts: Conflict[] = [];

    try {
      await this.backend.commit(
        batch.map(([id]) => id),
        (latest) => {
          // A transaction may be planned again; start clean each time.
          written.clear();
          conflicts = [];
          const extra: StoredRecord[] = [];

          for (const [id, entry] of batch) {
            const codec = codecFor(id)!;
            const record = latest.get(id);
            let value = entry.value;
            if ((record?.rev ?? null) !== entry.rev) {
              const theirs = record ? codec.normalize(record.value) : codec.empty();
              value = merge3(entry.base ?? codec.empty(), entry.value, theirs, (path, kept, other) => {
                conflicts.push({ key: uid(), recordId: id, path, kept, other });
              });
            }
            if (record && !codec.intact(record.value)) {
              extra.push({ id: `quarantine/${id}/${record.rev}`, rev: record.rev, value: record.value });
            }
            written.set(id, { id, rev: uid(), value });
          }
          return { put: [...written.values(), ...extra, ...meta] };
        },
      );
    } catch (cause) {
      this.failed = true;
      this.stashDirty();
      this.refreshStatus(cause instanceof Error && cause.message !== "" ? cause.message : String(cause));
      return false;
    }

    for (const [id, before] of batch) {
      const record = written.get(id)!;
      const now = this.entries.get(id)!;
      const untouched = now.value === before.value;
      const value = untouched ? record.value : merge3(before.value, now.value, record.value, () => undefined);
      this.entries.set(id, { base: record.value, rev: record.rev, value, dirty: !untouched, copied: false });
      if (value !== now.value) this.show(id);
    }
    this.pendingMeta = this.pendingMeta.filter((m) => !meta.includes(m));

    const recovered = this.failed;
    this.failed = false;
    if (recovered || this.stashed) this.stashDirty();
    if (recovered || conflicts.length > 0) {
      this.setStatus({ conflicts: [...this.status.conflicts, ...conflicts] });
      this.refreshStatus();
    }
    this.channel?.post(batch.map(([id]) => id));
    return true;
  }

  // --- other tabs ------------------------------------------------------------

  /** Another tab saved these records; pick up its version. */
  reload(ids: string[]): Promise<void> {
    return this.enqueue(async () => {
      let records: StoredRecord[];
      try {
        records = await this.backend.read(ids);
      } catch {
        // Still consistent: the next write merges with whatever is there.
        return;
      }
      const found = new Map(records.map((r) => [r.id, r]));
      const conflicts: Conflict[] = [];

      for (const id of ids) {
        const codec = codecFor(id);
        if (codec === null) {
          const record = found.get(id);
          if (record) this.accept(record);
          // A fresh status object, so whoever reads a note from it looks again.
          this.setStatus({});
          continue;
        }
        const record = found.get(id);
        const entry = this.entries.get(id);
        if ((record?.rev ?? null) === (entry?.rev ?? null)) continue;

        const theirs = record ? codec.normalize(record.value) : codec.empty();
        const value = entry?.dirty
          ? merge3(entry.base ?? codec.empty(), entry.value, theirs, (path, kept, other) => {
              conflicts.push({ key: uid(), recordId: id, path, kept, other });
            })
          : theirs;
        if (!record && !entry?.dirty) this.entries.delete(id);
        else {
          this.entries.set(id, {
            base: theirs,
            rev: record?.rev ?? null,
            value,
            dirty: entry?.dirty ?? false,
            copied: entry?.copied ?? false,
          });
        }
        this.show(id);
      }
      if (conflicts.length > 0) this.setStatus({ conflicts: [...this.status.conflicts, ...conflicts] });
    });
  }

  // --- bringing data in ------------------------------------------------------

  /**
   * Copies records over from the old storage. They show at once; if the copy
   * cannot be written they stay readable and the next write tries again.
   * `meta` records what was copied, in the same transaction.
   */
  seed(records: { id: string; value: unknown }[], metaKey: string, metaValue: unknown): Promise<boolean> {
    for (const { id, value } of records) {
      const codec = codecFor(id);
      if (codec === null) continue;
      const entry = this.entries.get(id);
      const incoming = codec.normalize(value);
      const next = entry ? fillIn(entry.value, incoming, () => undefined) : incoming;
      if (entry && same(entry.value, next)) continue;
      this.entries.set(id, {
        base: entry?.base,
        rev: entry?.rev ?? null,
        value: next,
        dirty: true,
        copied: entry?.dirty ? entry.copied : true,
      });
    }
    this.meta.set(metaKey, metaValue);
    this.pendingMeta.push({ id: `meta/${metaKey}`, rev: uid(), value: metaValue });
    this.rebuildViews();
    return this.flush();
  }

  /**
   * Adds older data to what is here, keeping what is here wherever the two
   * disagree. All or nothing, and read back before it is reported as done.
   */
  async mergeIn(records: { id: string; value: unknown }[]): Promise<MergeResult> {
    const incoming = new Map<string, unknown>();
    for (const { id, value } of records) {
      const codec = codecFor(id);
      if (codec !== null) incoming.set(id, codec.normalize(value));
    }
    const ids = [...incoming.keys()];
    if (!(await this.flush())) throw new Error(this.status.error ?? "Earlier changes are not saved yet.");

    let conflicts: MergeResult["conflicts"] = [];
    await this.enqueue(() =>
      this.backend.commit(ids, (latest) => {
        conflicts = [];
        const put: StoredRecord[] = [];
        for (const [id, value] of incoming) {
          const codec = codecFor(id)!;
          const record = latest.get(id);
          const current = record ? codec.normalize(record.value) : codec.empty();
          const next = fillIn(current, value, (path, kept, other) => conflicts.push({ recordId: id, path, kept, other }));
          if (record && !codec.intact(record.value)) {
            put.push({ id: `quarantine/${id}/${record.rev}`, rev: record.rev, value: record.value });
          }
          if (!record || !same(current, next)) put.push({ id, rev: uid(), value: next });
        }
        return { put };
      }),
    );

    await this.verify(incoming);
    await this.reload(ids);
    this.channel?.post(ids);
    return { conflicts };
  }

  /** Adding the same data again must change nothing; if it would, something did not land. */
  private async verify(incoming: Map<string, unknown>): Promise<void> {
    const saved = new Map((await this.backend.read([...incoming.keys()])).map((r) => [r.id, r]));
    for (const [id, value] of incoming) {
      const codec = codecFor(id)!;
      const current = codec.normalize(saved.get(id)?.value);
      if (!saved.has(id) || !same(fillIn(current, value, () => undefined), current)) {
        throw new Error("The saved copy does not match what was imported.");
      }
    }
  }

  /** Records a fact about the store itself, such as a finished import. */
  async writeMeta(key: string, value: unknown): Promise<void> {
    const id = `meta/${key}`;
    await this.enqueue(() => this.backend.commit([], () => ({ put: [{ id, rev: uid(), value }] })));
    this.meta.set(key, value);
    this.channel?.post([id]);
  }

  /** Swaps everything for the given records, in one transaction. */
  async replaceAll(records: { id: string; value: unknown }[]): Promise<void> {
    const put = records.flatMap(({ id, value }) => {
      const codec = codecFor(id);
      return codec === null ? [] : [{ id, rev: uid(), value: codec.normalize(value) }];
    });
    const ids = [...new Set([...this.entries.keys(), ...put.map((r) => r.id)])];
    await this.enqueue(async () => {
      await this.backend.commit([], () => ({ put, remove: ids }));
      // Whatever was waiting to be saved belonged to the data just replaced.
      for (const [id, entry] of this.entries) this.entries.set(id, { ...entry, dirty: false });
      this.failed = false;
      this.stashDirty();
      this.refreshStatus();
    });
    await this.reload(ids);
    this.channel?.post(ids);
  }

  // --- internals -------------------------------------------------------------

  private accept(record: StoredRecord): void {
    if (record.id.startsWith("meta/")) {
      this.meta.set(record.id.slice(5), record.value);
      return;
    }
    const codec = codecFor(record.id);
    if (codec === null) return;
    if (!codec.intact(record.value)) this.status = { ...this.status, damaged: [...this.status.damaged, record.id] };
    const value = codec.normalize(record.value);
    this.entries.set(record.id, { base: value, rev: record.rev, value, dirty: false, copied: false });
  }

  /** True while the stash holds something, so a clean save knows to empty it. */
  private stashed = false;

  private replayStash(): void {
    const edits = this.stash?.load() ?? [];
    if (edits.length === 0) return;
    this.stashed = true;
    const conflicts: Conflict[] = [];
    for (const edit of edits) {
      const codec = codecFor(edit.id);
      if (codec === null) continue;
      const entry = this.entries.get(edit.id) ?? {
        base: undefined, rev: null, value: codec.empty(), dirty: false, copied: false,
      };
      const base = edit.base === undefined || edit.base === null ? codec.empty() : codec.normalize(edit.base);
      const mine = codec.normalize(edit.value);
      // It was saved after all, in the moment the page closed. Water adds up
      // when merged, so applying it again would count it twice.
      if (same(mine, entry.value)) continue;
      const value = merge3(base, mine, entry.value, (path, kept, other) => {
        conflicts.push({ key: uid(), recordId: edit.id, path, kept, other });
      });
      this.entries.set(edit.id, { ...entry, value, dirty: true });
    }
    this.status = { ...this.status, conflicts };
    this.rebuildViews();
    this.schedule();
  }

  /**
   * Called as the page goes away. A write takes a few milliseconds the page may
   * not have, so anything outstanding is also put where the next visit looks.
   */
  stashPending(): void {
    if ([...this.entries.values()].some((e) => e.dirty)) this.stashDirty();
  }

  private stashDirty(): void {
    const edits = [...this.entries]
      .filter(([, e]) => e.dirty && !e.copied)
      .map(([id, e]) => ({ id, base: e.base, value: e.value }));
    this.stash?.save(edits);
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
    const dirty = this.failed ? [...this.entries].filter(([, e]) => e.dirty) : [];
    this.setStatus({
      unsaved: dirty.filter(([, e]) => !e.copied).map(([id]) => id),
      copyFailed: dirty.some(([, e]) => e.copied),
      error: this.failed ? (error ?? this.status.error) : null,
    });
  }

  private setStatus(patch: Partial<StoreStatus>): void {
    this.status = { ...this.status, ...patch };
    this.notify("status");
  }

  private notify(topic: string): void {
    this.listeners.get(topic)?.forEach((fn) => fn());
  }
}

export function isStashedEdit(raw: unknown): raw is StashedEdit {
  return isObject(raw) && typeof raw.id === "string" && codecFor(raw.id) !== null;
}
