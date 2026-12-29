import { OfflineError } from './errors';
import type { Sealed, StoreKeys } from './seal';

const NAME = 'flicker-offline';
const VERSION = 1;

/** The restaurant this browser belongs to now. One row. */
export interface DeviceRow {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly idleLockMinutes: number;
  readonly keyId: string;
  readonly keys: StoreKeys;
  /** Server time minus this device's clock. */
  readonly clockOffsetMs: number;
  /** The latest time seen, so that setting the clock back does not buy more days. */
  readonly latestMs: number;
}
export interface OutboxRow {
  /** The order in which records were made. */
  readonly seq: number;
  readonly tenantId: string;
  readonly id: string;
  /**
   * stuck: the server refused it, which should never happen. Kept until someone looks. seen: refused
   * too, and someone has looked. It stays here, and no longer counts as something to do.
   */
  readonly state: 'waiting' | 'sent' | 'stuck' | 'seen';
  /** Someone has looked at it, so it goes back to `seen` if it is refused once more. */
  readonly seen?: true;
  readonly sentAt?: number;
  readonly outcome?: { readonly status: string; readonly reason?: string };
  readonly sealed: Sealed;
  /** Made on another device and taken in here by QR. The server gets it from whichever is first. */
  readonly received?: true;
}
export interface PersonRow {
  readonly tenantId: string;
  readonly staffId: string;
  readonly sealed: Sealed;
}
export interface CopyRow {
  readonly tenantId: string;
  readonly name: string;
  readonly sealed: Sealed;
}
export interface TriesRow {
  readonly tenantId: string;
  readonly staffId: string;
  /** Wrong tries in a row. */
  readonly failed: number;
  readonly lockedUntil: number;
  /** All wrong tries since the server last checked this person's PIN here. Time does not lower it. */
  readonly wrong: number;
}

type StoreName = 'device' | 'outbox' | 'people' | 'copies' | 'tries';
export interface Stores {
  readonly device: IDBObjectStore;
  readonly outbox: IDBObjectStore;
  readonly people: IDBObjectStore;
  readonly copies: IDBObjectStore;
  readonly tries: IDBObjectStore;
}

export const ask = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** Everything from one restaurant in a store whose key starts with it. */
export const ofTenant = (tenantId: string) => IDBKeyRange.bound([tenantId], [tenantId, []]);

export interface Store {
  /**
   * One transaction over everything. Resolves only once the browser has written it down, and saves
   * nothing at all if `work` fails. `work` may wait only for this database: anything else, such as
   * a request or encryption, would end the transaction early.
   */
  run<T>(mode: IDBTransactionMode, work: (stores: Stores) => Promise<T>): Promise<T>;
  close(): void;
}

function open(factory: IDBFactory, onClosed: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('device');
      const outbox = db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      outbox.createIndex('record', ['tenantId', 'id'], { unique: true });
      outbox.createIndex('state', ['tenantId', 'state']);
      db.createObjectStore('people', { keyPath: ['tenantId', 'staffId'] });
      db.createObjectStore('copies', { keyPath: ['tenantId', 'name'] });
      db.createObjectStore('tries', { keyPath: ['tenantId', 'staffId'] });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      // Another tab has a newer version of the app: let it upgrade.
      db.onversionchange = () => {
        db.close();
        onClosed();
      };
      db.onclose = onClosed;
      resolve(db);
    };
  });
}

const isNamed = (err: unknown, name: string) => err instanceof Error && err.name === name;

/**
 * A full disk shows in three ways: a write that fails, a transaction that ends by itself, whose
 * waiting requests then say only `AbortError`, and a database that does not open any more.
 */
const plainly = (err: unknown, ended?: unknown): unknown =>
  [err, ended].some((e) => isNamed(e, 'QuotaExceededError'))
    ? new OfflineError('STORAGE_FULL')
    : err;

export function createStore(factory: IDBFactory): Store {
  let opened: Promise<IDBDatabase> | undefined;
  const reset = () => (opened = undefined);
  const connect = () => {
    opened ??= open(factory, reset);
    opened.catch(reset);
    return opened;
  };
  const names: StoreName[] = ['device', 'outbox', 'people', 'copies', 'tries'];

  return {
    async run(mode, work) {
      // strict: wait for the disk, so that a power cut a moment later loses nothing.
      const begin = async () =>
        (await connect()).transaction(names, mode, { durability: 'strict' });
      const tx = await begin()
        .catch((err: unknown) => {
          // The browser closed the database under us, as it may after a full disk. Open it again.
          if (!isNamed(err, 'InvalidStateError')) throw err;
          reset();
          return begin();
        })
        .catch((err: unknown) => {
          throw plainly(err);
        });
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Not saved'));
      });
      done.catch(() => undefined);
      const stores = Object.fromEntries(
        names.map((name) => [name, tx.objectStore(name)]),
      ) as unknown as Stores;
      let result;
      try {
        result = await work(stores);
      } catch (err) {
        try {
          tx.abort();
        } catch {
          // Already ended by the failure itself.
        }
        const ended = await done.then(
          () => undefined,
          (reason: unknown) => reason,
        );
        throw plainly(err, ended);
      }
      await done.catch((err: unknown) => {
        throw plainly(err);
      });
      return result;
    },
    close() {
      void opened?.then((db) => db.close()).catch(() => undefined);
      opened = undefined;
    },
  };
}
