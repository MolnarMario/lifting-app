import type { Backend, Changes, StoredRecord } from "./records.ts";

/**
 * The records, in IndexedDB. One object store keyed by record id is all it
 * takes; what makes it worth having over localStorage is that a write touches
 * one day instead of the whole history, and that read-check-write is a single
 * transaction even with several tabs open.
 */

const DB_NAME = "ironlog";
const STORE = "records";
/** Some browsers have been seen never answering an open request. */
const OPEN_TIMEOUT_MS = 5000;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error("The browser's database did not respond."));
    }, OPEN_TIMEOUT_MS);
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (late) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error ?? new Error("The browser's database could not be opened."));
    };
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Connects when first used, and again whenever the connection was lost or never made. */
export class IdbBackend implements Backend {
  private db: IDBDatabase | null = null;

  private adopt(db: IDBDatabase): IDBDatabase {
    // A browser may close the connection (storage pressure, a newer version in
    // another tab). Forgetting it means the next call opens a fresh one.
    db.onclose = () => {
      this.db = null;
    };
    db.onversionchange = () => {
      db.close();
      this.db = null;
    };
    this.db = db;
    return db;
  }

  private async connection(): Promise<IDBDatabase> {
    return this.db ?? this.adopt(await openDatabase());
  }

  async readAll(): Promise<StoredRecord[]> {
    const db = await this.connection();
    return result(db.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<StoredRecord[]>);
  }

  async read(ids: string[]): Promise<StoredRecord[]> {
    if (ids.length === 0) return [];
    const store = (await this.connection()).transaction(STORE).objectStore(STORE);
    const found = await Promise.all(ids.map((id) => result(store.get(id) as IDBRequest<StoredRecord | undefined>)));
    return found.filter((r) => r !== undefined);
  }

  async commit(ids: string[] | "all", plan: (latest: Map<string, StoredRecord>) => Changes): Promise<void> {
    const db = await this.connection();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let cause: unknown = null;

      // Only `complete` means the data is on its way to disk. A full disk can
      // still abort the transaction after every request in it succeeded.
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(cause ?? tx.error ?? new Error("The browser refused to save."));

      const write = (latest: Map<string, StoredRecord>) => {
        try {
          const { put = [], remove = [] } = plan(latest);
          for (const id of remove) store.delete(id);
          for (const record of put) store.put(record);
        } catch (error) {
          cause = error;
          tx.abort();
        }
      };

      if (ids === "all") {
        const request = store.getAll() as IDBRequest<StoredRecord[]>;
        request.onsuccess = () => write(new Map(request.result.map((r) => [r.id, r])));
        return;
      }
      if (ids.length === 0) {
        write(new Map());
        return;
      }
      const latest = new Map<string, StoredRecord>();
      let waiting = ids.length;
      for (const id of ids) {
        const request = store.get(id) as IDBRequest<StoredRecord | undefined>;
        request.onsuccess = () => {
          if (request.result) latest.set(id, request.result);
          if (--waiting === 0) write(latest);
        };
      }
    });
  }
}
