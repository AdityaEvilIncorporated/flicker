import {
  MAX_BATCH_BYTES,
  MAX_BATCH_RECORDS,
  MAX_RECORD_BYTES,
  OFFLINE_DAYS,
  type OfflinePerson,
  type OfflineStart,
  type OfflineState,
  type SyncRecord,
  type SyncResult,
} from '../wire';
import { importStoreKey, pinCheck, seal, unseal } from './seal';
import {
  ask,
  createStore,
  ofTenant,
  type CopyRow,
  type DeviceRow,
  type OutboxRow,
  type PersonRow,
  type Stores,
  type TriesRow,
} from './store';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WARN_DAYS = 4;
const KEEP_SENT_MS = 3 * DAY;
const REQUEST_TIMEOUT_MS = 20_000;
const REFRESH_MS = MINUTE;
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 5 * MINUTE;
const STORAGE_NEARLY_FULL = 0.9;
/** The same as on the server (packages/station/staff/attempts.ts). */
const MAX_PIN_TRIES = 5;
const PIN_LOCK_MINUTES = [5, 15, 60];
const FEATURES = '$features';

export type OfflineErrorCode =
  /** This browser is not one of the restaurant's devices, or was never online with this app. */
  | 'NOT_SET_UP'
  /** Nobody has entered a PIN, or the device locked itself. */
  | 'PIN_REQUIRED'
  | 'PIN_INCORRECT'
  | 'PIN_LOCKED'
  /** This person has not signed in on this device with internet in the last 14 days. */
  | 'NOT_KNOWN_HERE'
  | 'NOT_ALLOWED'
  | 'FEATURES_EXPIRED'
  | 'DOCK_OFF'
  | 'TOO_LARGE'
  | 'ID_IN_USE'
  /** The browser has no room. The record was NOT saved. */
  | 'STORAGE_FULL'
  /** The server could not be reached, or refused. */
  | 'NO_ANSWER';

export class OfflineError extends Error {
  readonly code: OfflineErrorCode;
  readonly retryAfterSeconds?: number;
  constructor(code: OfflineErrorCode, retryAfterSeconds?: number) {
    super(code);
    this.name = 'OfflineError';
    this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface SignedInPerson {
  readonly staffId: string;
  readonly name: string;
  readonly role: string;
  readonly permissions: readonly string[];
}
export interface Approval {
  readonly staffId: string;
  readonly action: string;
  readonly pass: string;
}
export interface LocalRecord {
  readonly id: string;
  readonly kind: string;
  readonly body: unknown;
  readonly madeAt: string;
  readonly staffId: string;
  readonly state: OutboxRow['state'];
  /** What the server answered: saved, review, held or dismissed, and why. */
  readonly outcome?: OutboxRow['outcome'];
}

export interface OfflineStatus {
  /**
   * ready: this browser is a device of the restaurant. needs_setup: it still holds the records, but
   * lost its sign-in, so nothing can be sent until an owner sets it up. removed: a manager removed it.
   */
  readonly device: 'none' | 'ready' | 'needs_setup' | 'removed';
  /** Whether the last request reached the server. */
  readonly online: boolean;
  readonly syncing: boolean;
  /** Saved here, not yet on the server. */
  readonly waiting: number;
  /** Refused by the server, or unreadable. Still here. */
  readonly stuck: number;
  /** On the server, waiting for a decision by staff. As of the last contact. */
  readonly attention: number;
  /** Unsent records of another restaurant that used this browser. Sealed until it signs in again. */
  readonly leftBehind: number;
  readonly features: {
    readonly docks: Readonly<Record<string, boolean>>;
    readonly daysLeft: number;
    readonly state: 'fresh' | 'ending' | 'expired';
  };
  /** not_kept: the browser may clear records by itself when it runs short. */
  readonly storage: 'ok' | 'not_kept' | 'nearly_full';
}

export interface OfflineClientOptions {
  readonly fetch?: typeof fetch;
  readonly indexedDB?: IDBFactory;
  readonly now?: () => number;
  /** False in tests: nothing is sent or refreshed unless asked. */
  readonly automatic?: boolean;
}

interface SealedRecord extends SyncRecord {
  readonly staffId: string;
}
interface SealedPerson extends OfflinePerson {
  readonly pass: string;
  readonly expiresAt: number;
  readonly check: number;
}
interface Features {
  readonly docks: Readonly<Record<string, boolean>>;
  readonly savedAt: number;
}

const NOTHING: OfflineStatus = {
  device: 'none',
  online: true,
  syncing: false,
  waiting: 0,
  stuck: 0,
  attention: 0,
  leftBehind: 0,
  features: { docks: {}, daysLeft: 0, state: 'expired' },
  storage: 'ok',
};

const bytesOf = (value: string) => new TextEncoder().encode(value).byteLength;
const place = (tenantId: string, store: string, key: string) => `${tenantId}/${store}/${key}`;

/**
 * Keeps records on the device and sends them. A record is saved here first, always, also with
 * internet, and leaves the outbox only when the server says that it has it.
 */
export function createOfflineClient(options: OfflineClientOptions = {}) {
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const store = createStore(options.indexedDB ?? indexedDB);
  const clock = options.now ?? (() => Date.now());
  const automatic = options.automatic ?? true;
  const channel =
    automatic && typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel('flicker-offline')
      : undefined;

  let status = NOTHING;
  let removed = false;
  let needsSetup = false;
  let attention = 0;
  let person:
    | (SignedInPerson & {
        readonly tenantId: string;
        readonly deviceId: string;
        readonly pass: string;
        readonly passExpiresAt: number;
        readonly idleMs: number;
      })
    | undefined;
  let lastTouch = 0;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let closed = false;
  const listeners = new Set<() => void>();

  const publish = (change: Partial<OfflineStatus>) => {
    const next = { ...status, ...change };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of listeners) listener();
  };

  // --- the device ---------------------------------------------------------------------------

  const readDevice = (stores: Stores) =>
    ask<DeviceRow | undefined>(stores.device.get('this') as IDBRequest<DeviceRow | undefined>);

  const timeOn = (device: DeviceRow) => Math.max(clock() + device.clockOffsetMs, device.latestMs);

  async function device(): Promise<DeviceRow> {
    const row = await store.run('readonly', readDevice);
    if (row === undefined) throw new OfflineError('NOT_SET_UP');
    return row;
  }

  /** Remembers how late it is, before anything is refused or allowed because of the time. */
  async function noteTime(): Promise<DeviceRow | undefined> {
    return store.run('readwrite', async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return undefined;
      const next = { ...row, latestMs: timeOn(row) };
      await ask(stores.device.put(next, 'this'));
      return next;
    });
  }

  async function deviceNow(): Promise<DeviceRow> {
    const row = await noteTime();
    if (row === undefined) throw new OfflineError('NOT_SET_UP');
    return row;
  }

  /** Inside a transaction: the device must still be the one that sealed the value. */
  async function sameDevice(stores: Stores, expected: DeviceRow): Promise<DeviceRow> {
    const row = await readDevice(stores);
    if (row?.tenantId !== expected.tenantId || row.deviceId !== expected.deviceId) {
      throw new OfflineError('NOT_SET_UP');
    }
    return row;
  }

  const sealFor = (row: DeviceRow, where: string, value: unknown) => {
    const key = row.keys[row.keyId];
    if (key === undefined) throw new OfflineError('NOT_SET_UP');
    return seal(key, row.keyId, where, value);
  };

  /** Everything but unsent records goes. Those stay, sealed, and the key goes with the rest. */
  async function forgetTenant(stores: Stores, tenantId: string): Promise<void> {
    await ask(stores.people.delete(ofTenant(tenantId)));
    await ask(stores.copies.delete(ofTenant(tenantId)));
    await ask(stores.tries.delete(ofTenant(tenantId)));
    const sent = await ask(
      stores.outbox.index('state').getAllKeys(IDBKeyRange.only([tenantId, 'sent'])),
    );
    for (const seq of sent) await ask(stores.outbox.delete(seq));
  }

  async function forget(): Promise<void> {
    person = undefined;
    attention = 0;
    await store.run('readwrite', async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return;
      await forgetTenant(stores, row.tenantId);
      await ask(stores.device.delete('this'));
    });
  }

  // --- requests -----------------------------------------------------------------------------

  type Answer<T> =
    | { readonly ok: true; readonly body: T }
    | {
        readonly ok: false;
        /** Undefined when nothing came back. */
        readonly http: number | undefined;
        readonly code: string | undefined;
        readonly retryAfterMs?: number;
      };

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer<T>> {
    let res: Response;
    let answer: unknown;
    try {
      res = await send(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          'x-background': '1',
          ...(method === 'POST' ? { 'x-record-id': crypto.randomUUID() } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      answer = await res.json();
    } catch {
      // No internet, or a page from a hotel's Wi-Fi instead of our server.
      publish({ online: false });
      return { ok: false, http: undefined, code: undefined };
    }
    publish({ online: res.status < 502 });
    if (res.ok) {
      needsSetup = false;
      return { ok: true, body: answer as T };
    }
    const code = (answer as { error?: { code?: string } } | null)?.error?.code;
    const wait = Number(res.headers.get('retry-after'));
    return {
      ok: false,
      http: res.status,
      code,
      ...(wait > 0 ? { retryAfterMs: wait * 1000 } : {}),
    };
  }

  /** The answers that mean this browser no longer belongs to the restaurant. */
  async function noticeRemoval(answer: { code: string | undefined }): Promise<void> {
    if (answer.code === 'DEVICE_REQUIRED') needsSetup = true;
    if (answer.code !== 'DEVICE_REMOVED') return;
    removed = true;
    await forget();
  }

  // --- status -------------------------------------------------------------------------------

  function featuresAt(features: Features | undefined, nowMs: number): OfflineStatus['features'] {
    if (features === undefined) return NOTHING.features;
    const left = features.savedAt + OFFLINE_DAYS * DAY - nowMs;
    if (left <= 0) return { docks: {}, daysLeft: 0, state: 'expired' };
    const daysLeft = Math.ceil(left / DAY);
    return { docks: features.docks, daysLeft, state: daysLeft <= WARN_DAYS ? 'ending' : 'fresh' };
  }

  async function readStorage(): Promise<OfflineStatus['storage']> {
    const manager = globalThis.navigator?.storage;
    if (manager === undefined) return 'not_kept';
    try {
      const { usage = 0, quota = 0 } = await manager.estimate();
      if (quota > 0 && usage / quota > STORAGE_NEARLY_FULL) return 'nearly_full';
      return (await manager.persisted()) ? 'ok' : 'not_kept';
    } catch {
      return 'not_kept';
    }
  }

  async function updateStatus(tellOthers = false): Promise<void> {
    if (closed) return;
    const read = await store.run('readonly', async (stores) => {
      const row = await readDevice(stores);
      const all = stores.outbox.index('state');
      const countOf = (tenantId: string, state: string) =>
        ask(all.count(IDBKeyRange.only([tenantId, state])));
      const total = await ask(stores.outbox.count());
      if (row === undefined) return { row, leftBehind: total, waiting: 0, stuck: 0 };
      const waiting = await countOf(row.tenantId, 'waiting');
      const stuck = await countOf(row.tenantId, 'stuck');
      const sent = await countOf(row.tenantId, 'sent');
      return { row, waiting, stuck, leftBehind: total - waiting - stuck - sent };
    });
    const { row, waiting, stuck, leftBehind } = read;
    const features = row && (await readCopy<Features>(FEATURES));
    publish({
      device:
        row !== undefined ? (needsSetup ? 'needs_setup' : 'ready') : removed ? 'removed' : 'none',
      waiting,
      stuck,
      leftBehind,
      attention: row !== undefined ? attention : 0,
      features: featuresAt(features, row !== undefined ? timeOn(row) : clock()),
      storage: await readStorage(),
    });
    if (tellOthers) channel?.postMessage('changed');
  }

  // --- copies of the server's data -----------------------------------------------------------

  /** Keeps a copy, such as the menu, to show without the internet. Replaces the last one. */
  async function saveCopy(name: string, value: unknown): Promise<void> {
    const row = await device();
    const { tenantId } = row;
    const sealed = await sealFor(row, place(tenantId, 'copies', name), value);
    await store.run('readwrite', async (stores) => {
      await sameDevice(stores, row);
      await ask(stores.copies.put({ tenantId, name, sealed } satisfies CopyRow));
    });
  }

  async function readCopy<T>(name: string): Promise<T | undefined> {
    const found = await store.run('readonly', async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return undefined;
      const copy = await ask<CopyRow | undefined>(stores.copies.get([row.tenantId, name]));
      return copy && { row, copy };
    });
    if (found === undefined) return undefined;
    const { row, copy } = found;
    return unseal<T>(row.keys, place(row.tenantId, 'copies', name), copy.sealed);
  }

  // --- people and PINs ------------------------------------------------------------------------

  const personPlace = (tenantId: string, staffId: string) => place(tenantId, 'people', staffId);

  async function readPerson(row: DeviceRow, staffId: string): Promise<SealedPerson | undefined> {
    const found = await store.run('readonly', (stores) =>
      ask<PersonRow | undefined>(stores.people.get([row.tenantId, staffId])),
    );
    return found && unseal(row.keys, personPlace(row.tenantId, staffId), found.sealed);
  }

  /** Learns what changed on the server: people who left, new PINs and roles, docks, the time. */
  async function takeState(row: DeviceRow, state: OfflineState): Promise<void> {
    const { tenantId } = row;
    const serverMs = Date.parse(state.now);
    const fresh: DeviceRow = {
      ...row,
      idleLockMinutes: state.idleLockMinutes,
      clockOffsetMs: serverMs - clock(),
      latestMs: serverMs,
    };
    const known = await store.run('readonly', (stores) =>
      ask<PersonRow[]>(stores.people.getAll(ofTenant(tenantId))),
    );
    const puts: PersonRow[] = [];
    const gone: string[] = [];
    for (const { staffId, sealed } of known) {
      const old = await unseal<SealedPerson>(row.keys, personPlace(tenantId, staffId), sealed);
      const now = state.people.find((p) => p.id === staffId);
      if (old === undefined || now?.pinMark !== old.pinMark || old.expiresAt <= serverMs) {
        gone.push(staffId);
        continue;
      }
      const next: SealedPerson = { ...old, ...now };
      puts.push({
        tenantId,
        staffId,
        sealed: await sealFor(fresh, personPlace(tenantId, staffId), next),
      });
    }
    const features: Features = { docks: state.docks, savedAt: serverMs };
    const sealed = await sealFor(fresh, place(tenantId, 'copies', FEATURES), features);

    await store.run('readwrite', async (stores) => {
      await sameDevice(stores, row);
      await ask(stores.device.put(fresh, 'this'));
      for (const next of puts) await ask(stores.people.put(next));
      for (const staffId of gone) await ask(stores.people.delete([tenantId, staffId]));
      await ask(stores.copies.put({ tenantId, name: FEATURES, sealed } satisfies CopyRow));
      const sent = await ask<OutboxRow[]>(
        stores.outbox.index('state').getAll(IDBKeyRange.only([tenantId, 'sent'])),
      );
      for (const old of sent) {
        if ((old.sentAt ?? 0) < serverMs - KEEP_SENT_MS) await ask(stores.outbox.delete(old.seq));
      }
    });

    attention = state.attention;
    if (person !== undefined) {
      const now = state.people.find((p) => p.id === person?.staffId);
      if (now === undefined || gone.includes(now.id)) person = undefined;
      else {
        const { name, role, permissions } = now;
        const idleMs = state.idleLockMinutes * MINUTE;
        person = { ...person, name, role, permissions, idleMs };
      }
    }
  }

  /**
   * Call right after `POST /api/staff-session` said yes. Prepares this device, and this person's
   * PIN, for working without the internet.
   */
  async function signedIn(input: { staffId: string; pin: string }): Promise<SignedInPerson> {
    const answer = await call<OfflineStart>('POST', '/api/offline/start');
    if (!answer.ok) {
      await noticeRemoval(answer);
      await updateStatus(true);
      throw new OfflineError(answer.code === 'PIN_REQUIRED' ? 'PIN_REQUIRED' : 'NO_ANSWER');
    }
    const start = answer.body;
    const { tenantId, deviceId, staffId } = start;
    const now = start.people.find((p) => p.id === staffId);
    if (now === undefined || staffId.toLowerCase() !== input.staffId.toLowerCase()) {
      throw new OfflineError('PIN_REQUIRED');
    }
    const { keyId, key } = await importStoreKey(start.storeKey);
    const serverMs = Date.parse(start.now);

    const row = await store.run('readwrite', async (stores) => {
      const before = await readDevice(stores);
      if (before !== undefined && before.tenantId !== tenantId) {
        await forgetTenant(stores, before.tenantId);
      }
      const next: DeviceRow = {
        tenantId,
        deviceId,
        idleLockMinutes: start.idleLockMinutes,
        keyId,
        // Older keys of the same restaurant stay, so that nothing sealed with them is lost.
        keys: { ...(before?.tenantId === tenantId ? before.keys : {}), [keyId]: key },
        clockOffsetMs: serverMs - clock(),
        latestMs: serverMs,
      };
      await ask(stores.device.put(next, 'this'));
      return next;
    });
    removed = false;

    const known: SealedPerson = {
      ...now,
      pass: start.pass,
      expiresAt: Date.parse(start.passExpiresAt),
      check: await pinCheck(tenantId, staffId, input.pin),
    };
    const sealed = await sealFor(row, personPlace(tenantId, staffId), known);
    await store.run('readwrite', async (stores) => {
      await sameDevice(stores, row);
      await ask(stores.people.put({ tenantId, staffId, sealed } satisfies PersonRow));
      await ask(stores.tries.delete([tenantId, staffId]));
    });
    await takeState(row, start);
    // Asks the browser not to clear our records by itself.
    await globalThis.navigator?.storage?.persist?.().catch(() => false);
    const signed = enter(row, known);
    await updateStatus(true);
    soon(0);
    return signed;
  }

  function enter(row: DeviceRow, found: SealedPerson): SignedInPerson {
    const { tenantId, deviceId } = row;
    const { id: staffId, name, role, permissions, pass, expiresAt: passExpiresAt } = found;
    const idleMs = row.idleLockMinutes * MINUTE;
    const signed = { staffId, name, role, permissions };
    person = { ...signed, pass, passExpiresAt, idleMs, tenantId, deviceId };
    lastTouch = clock();
    return signed;
  }

  /** Counts the try first and checks after, so that closing the page does not give a free one. */
  async function checkPin(
    row: DeviceRow,
    input: { staffId: string; pin: string },
  ): Promise<SealedPerson> {
    const { tenantId } = row;
    const { staffId } = input;
    const found = await readPerson(row, staffId);
    if (found === undefined || found.expiresAt <= timeOn(row)) {
      throw new OfflineError('NOT_KNOWN_HERE');
    }
    const lockedUntil = await store.run('readwrite', async (stores) => {
      const current = await sameDevice(stores, row);
      const nowMs = timeOn(current);
      const before = (await ask<TriesRow | undefined>(stores.tries.get([tenantId, staffId]))) ?? {
        tenantId,
        staffId,
        failed: 0,
        locks: 0,
        lockedUntil: 0,
      };
      if (before.lockedUntil > nowMs) {
        throw new OfflineError('PIN_LOCKED', Math.ceil((before.lockedUntil - nowMs) / 1000));
      }
      const failed = (before.lockedUntil > 0 ? 0 : before.failed) + 1;
      const locks = failed >= MAX_PIN_TRIES;
      const minutes = PIN_LOCK_MINUTES[Math.min(before.locks, PIN_LOCK_MINUTES.length - 1)] ?? 60;
      const next: TriesRow = {
        ...before,
        failed,
        locks: before.locks + (locks ? 1 : 0),
        lockedUntil: locks ? nowMs + minutes * MINUTE : 0,
      };
      await ask(stores.tries.put(next));
      return locks ? Math.ceil((next.lockedUntil - nowMs) / 1000) : undefined;
    });
    if ((await pinCheck(tenantId, staffId, input.pin)) !== found.check) {
      throw lockedUntil !== undefined
        ? new OfflineError('PIN_LOCKED', lockedUntil)
        : new OfflineError('PIN_INCORRECT');
    }
    await store.run('readwrite', (stores) => ask(stores.tries.delete([tenantId, staffId])));
    return found;
  }

  /** A PIN without the internet, for someone who used this device in the last 14 days. */
  async function signInOffline(input: { staffId: string; pin: string }): Promise<SignedInPerson> {
    const row = await deviceNow();
    return enter(row, await checkPin(row, input));
  }

  /** A manager's PIN on someone else's screen. Give the answer to `save` with the record. */
  async function approve(input: {
    staffId: string;
    pin: string;
    action: string;
  }): Promise<Approval> {
    const found = await checkPin(await deviceNow(), input);
    if (!found.permissions.includes(input.action)) throw new OfflineError('NOT_ALLOWED');
    return { staffId: found.id, action: input.action, pass: found.pass };
  }

  /** Who may sign in without the internet: the names for the PIN screen. */
  async function people(): Promise<readonly SignedInPerson[]> {
    const row = await device();
    const rows = await store.run('readonly', (stores) =>
      ask<PersonRow[]>(stores.people.getAll(ofTenant(row.tenantId))),
    );
    const nowMs = timeOn(row);
    const found: SignedInPerson[] = [];
    for (const { staffId, sealed } of rows) {
      const p = await unseal<SealedPerson>(row.keys, personPlace(row.tenantId, staffId), sealed);
      if (p === undefined || p.expiresAt <= nowMs) continue;
      found.push({ staffId, name: p.name, role: p.role, permissions: p.permissions });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Locks the device once it has been idle too long. */
  function lockIfIdle(): void {
    if (person !== undefined && Math.abs(clock() - lastTouch) >= person.idleMs) person = undefined;
  }

  function current(row: DeviceRow) {
    lockIfIdle();
    if (
      person?.tenantId !== row.tenantId ||
      person.deviceId !== row.deviceId ||
      person.passExpiresAt <= timeOn(row)
    ) {
      person = undefined;
    }
    return person;
  }

  async function whoIsIn(): Promise<SignedInPerson | undefined> {
    const row = await store.run('readonly', readDevice);
    const found = row && current(row);
    if (!found) return undefined;
    const { staffId, name, role, permissions } = found;
    return { staffId, name, role, permissions };
  }

  // --- saving -------------------------------------------------------------------------------

  /**
   * Saves a new record on this device. When this resolves, the record is on the disk and will
   * reach the server once. If it rejects, nothing was saved: say so on the screen. Pass your own
   * `id` when a tap may be repeated: the same id and content are saved once.
   */
  async function save(
    kind: string,
    body: unknown,
    extra: { id?: string; approval?: Approval } = {},
  ): Promise<{ id: string }> {
    const row = await device();
    const who = current(row);
    if (who === undefined) throw new OfflineError('PIN_REQUIRED');
    const nowMs = timeOn(row);
    const features = featuresAt(await readCopy<Features>(FEATURES), nowMs);
    if (features.state === 'expired') throw new OfflineError('FEATURES_EXPIRED');
    const dock = features.docks[kind.slice(0, kind.indexOf('.'))];
    if (dock === false) throw new OfflineError('DOCK_OFF');

    const { tenantId } = row;
    const id = (extra.id ?? crypto.randomUUID()).toLowerCase();
    const record: SealedRecord = {
      id,
      kind,
      madeAt: new Date(nowMs).toISOString(),
      pass: who.pass,
      ...(extra.approval !== undefined ? { approvalPass: extra.approval.pass } : {}),
      body: JSON.stringify(body),
      staffId: who.staffId,
    };
    if (bytesOf(JSON.stringify(record)) > MAX_RECORD_BYTES) throw new OfflineError('TOO_LARGE');
    const where = place(tenantId, 'outbox', id);
    const sealed = await sealFor(row, where, record);

    let earlier: OutboxRow | undefined;
    try {
      earlier = await store.run('readwrite', async (stores) => {
        const latest = await sameDevice(stores, row);
        const found = await ask<OutboxRow | undefined>(
          stores.outbox.index('record').get([tenantId, id]),
        );
        if (found !== undefined) return found;
        const added: Omit<OutboxRow, 'seq'> = { tenantId, id, state: 'waiting', sealed };
        await ask(stores.outbox.add(added));
        const latestMs = Math.max(latest.latestMs, nowMs);
        await ask(stores.device.put({ ...latest, latestMs }, 'this'));
        return undefined;
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        throw new OfflineError('STORAGE_FULL');
      }
      throw err;
    }
    if (earlier !== undefined) {
      const old = await unseal<SealedRecord>(row.keys, where, earlier.sealed);
      if (old?.kind !== kind || old.body !== record.body) throw new OfflineError('ID_IN_USE');
    }
    lastTouch = clock();
    await updateStatus(true);
    soon(0);
    return { id };
  }

  /** This device's own records, oldest first: all unsent ones, and those sent in the last days. */
  async function records(kind?: string): Promise<readonly LocalRecord[]> {
    const { row, rows } = await store.run('readonly', async (stores) => {
      const found = await readDevice(stores);
      if (found === undefined) throw new OfflineError('NOT_SET_UP');
      const range = IDBKeyRange.bound([found.tenantId], [found.tenantId, []]);
      const all = await ask<OutboxRow[]>(stores.outbox.index('state').getAll(range));
      return { row: found, rows: all.sort((a, b) => a.seq - b.seq) };
    });
    const out: LocalRecord[] = [];
    for (const { id, state, outcome, sealed } of rows) {
      const r = await unseal<SealedRecord>(row.keys, place(row.tenantId, 'outbox', id), sealed);
      if (r === undefined || (kind !== undefined && r.kind !== kind)) continue;
      out.push({
        id,
        kind: r.kind,
        body: JSON.parse(r.body) as unknown,
        madeAt: r.madeAt,
        staffId: r.staffId,
        state,
        ...(outcome !== undefined ? { outcome } : {}),
      });
    }
    return out;
  }

  // --- sending ------------------------------------------------------------------------------

  type Sent = 'done' | 'more' | { retryAfterMs?: number };

  async function sendBatch(limit: number): Promise<Sent> {
    const found = await store.run('readonly', async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return undefined;
      const rows = await ask<OutboxRow[]>(
        stores.outbox.index('state').getAll(IDBKeyRange.only([row.tenantId, 'waiting']), limit),
      );
      return { row, rows };
    });
    if (found === undefined || found.rows.length === 0) return 'done';
    const { row, rows } = found;
    const { tenantId } = row;

    const batch: SyncRecord[] = [];
    const results: SyncResult[] = [];
    let bytes = 0;
    for (const { id, sealed } of rows) {
      const r = await unseal<SealedRecord>(row.keys, place(tenantId, 'outbox', id), sealed);
      if (r === undefined) {
        results.push({ id, status: 'refused', reason: 'unreadable' });
        continue;
      }
      const { kind, madeAt, pass, approvalPass, body } = r;
      const record: SyncRecord = {
        id,
        kind,
        madeAt,
        pass,
        ...(approvalPass !== undefined ? { approvalPass } : {}),
        body,
      };
      const size = bytesOf(JSON.stringify(record)) + 1;
      if (batch.length > 0 && bytes + size > MAX_BATCH_BYTES) break;
      batch.push(record);
      bytes += size;
    }

    let next: Sent = 'more';
    if (batch.length > 0) {
      const answer = await call<{ results: SyncResult[] }>('POST', '/api/sync', {
        tenantId,
        records: batch,
      });
      if (answer.ok) {
        results.push(...answer.body.results);
        if (answer.body.results.some((r) => r.status === 'retry')) next = {};
      } else {
        await noticeRemoval(answer);
        const { http, retryAfterMs } = answer;
        const badRequest = http === 400 || http === 413;
        // Find the one record that the server cannot read, instead of blocking all the others.
        if (badRequest && batch.length > 1) return sendBatch(1);
        const [only] = batch;
        if (badRequest && only !== undefined) {
          results.push({ id: only.id, status: 'refused', reason: 'unreadable' });
        } else {
          next = retryAfterMs !== undefined ? { retryAfterMs } : {};
        }
      }
    }

    const byId = new Map(results.map((r) => [r.id, r]));
    const sentAt = timeOn(row);
    await store.run('readwrite', async (stores) => {
      for (const { seq } of rows) {
        const latest = await ask<OutboxRow | undefined>(stores.outbox.get(seq));
        const result = latest && byId.get(latest.id);
        if (latest?.state !== 'waiting' || result === undefined || result.status === 'retry') {
          continue;
        }
        const { status: answered, reason } = result;
        await ask(
          stores.outbox.put({
            ...latest,
            state: answered === 'refused' ? 'stuck' : 'sent',
            sentAt,
            outcome: { status: answered, ...(reason !== undefined ? { reason } : {}) },
          } satisfies OutboxRow),
        );
      }
    });
    await updateStatus(true);
    return next;
  }

  async function sendAll(): Promise<void> {
    publish({ syncing: true });
    try {
      let sent: Sent;
      do {
        again = false;
        sent = await sendBatch(MAX_BATCH_RECORDS);
      } while (sent === 'more' || (sent === 'done' && again));
      if (sent === 'done') {
        failures = 0;
      } else {
        failures += 1;
        const delay = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(failures - 1, 10));
        // Not all at the same moment when a whole restaurant comes back online.
        soon(Math.max(sent.retryAfterMs ?? 0, delay * (0.75 + Math.random() / 2)));
      }
    } finally {
      publish({ syncing: false });
    }
  }

  /** Sends what waits, one tab at a time. Two at once would do no harm, only double the work. */
  function sync(): Promise<void> {
    if (running !== undefined) {
      again = true;
      return running;
    }
    clearTimeout(timer);
    timer = undefined;
    const locks = automatic ? globalThis.navigator?.locks : undefined;
    const work = async () => {
      if (locks === undefined) return sendAll();
      await locks.request('flicker-sync', { ifAvailable: true }, async (lock) => {
        if (lock !== null) return sendAll();
        // Another tab is sending. Look again soon, in case it closes before it is done.
        soon(FIRST_RETRY_MS);
      });
    };
    running = work().finally(() => (running = undefined));
    return running;
  }

  function soon(delayMs: number): void {
    if (!automatic || closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void store
        .run('readonly', async (stores) => {
          const row = await readDevice(stores);
          if (row === undefined) return 0;
          const range = IDBKeyRange.only([row.tenantId, 'waiting']);
          return ask(stores.outbox.index('state').count(range));
        })
        .then((n) => (n > 0 ? sync() : undefined))
        .catch(() => undefined);
    }, delayMs);
  }

  /** Learns what changed, then sends what waits. */
  async function refresh(): Promise<void> {
    const row = await noteTime();
    if (row !== undefined) {
      const answer = await call<OfflineState>('GET', '/api/offline/state');
      if (!answer.ok) await noticeRemoval(answer);
      else if (answer.body.tenantId !== row.tenantId) await forget();
      else if (answer.body.deviceId === row.deviceId) await takeState(row, answer.body);
      // A new device of the same restaurant: the next PIN sign-in sorts it out.
      if (answer.ok) await sync();
    }
    await updateStatus(true);
  }

  // --- by itself ------------------------------------------------------------------------------

  const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
  const wake = () => {
    failures = 0;
    quietly(refresh());
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') wake();
  };
  const onOffline = () => publish({ online: false });
  let every: ReturnType<typeof setInterval> | undefined;
  if (automatic) {
    globalThis.addEventListener?.('online', wake);
    globalThis.addEventListener?.('offline', onOffline);
    globalThis.document?.addEventListener('visibilitychange', onVisible);
    if (channel !== undefined) channel.onmessage = () => quietly(updateStatus());
    every = setInterval(() => quietly(refresh()), REFRESH_MS);
    if (globalThis.navigator?.onLine === false) status = { ...status, online: false };
    quietly(updateStatus());
    wake();
  }

  return {
    signedIn,
    signInOffline,
    approve,
    people,
    person: whoIsIn,
    /** Someone is using the screen without saving anything. */
    touch() {
      lockIfIdle();
      if (person !== undefined) lastTouch = clock();
    },
    lock: () => void (person = undefined),
    save,
    records,
    saveCopy,
    readCopy,
    sync,
    refresh,
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(every);
      globalThis.removeEventListener?.('online', wake);
      globalThis.removeEventListener?.('offline', onOffline);
      globalThis.document?.removeEventListener('visibilitychange', onVisible);
      channel?.close();
      store.close();
    },
  };
}
export type OfflineClient = ReturnType<typeof createOfflineClient>;
