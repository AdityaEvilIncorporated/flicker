import {
  MAX_BATCH_BYTES,
  MAX_BATCH_RECORDS,
  MAX_RECORD_BYTES,
  OFFLINE_DAYS,
  type OfflineApproval,
  type OfflinePerson,
  type OfflineStart,
  type OfflineState,
  type SyncRecord,
  type SyncResult,
} from '../wire';
import { OfflineError } from './errors';
import type { Handoff, HandoffRecord, SealedRecord, TakeIn } from './handoff';
import { importStoreKey, isSameSeal, pinCheck, seal, unseal } from './seal';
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
/** Someone is standing at the screen. After this the device checks the PIN itself. */
const PIN_TIMEOUT_MS = 8_000;
const REFRESH_MS = MINUTE;
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 5 * MINUTE;
const STORAGE_NEARLY_FULL = 0.9;
/** How long a record that the server could not read waits before it is sent again. */
const UNREADABLE_RETRY_MS = 15 * MINUTE;
const PIN_TRIES_BEFORE_LOCK = 5;
const PIN_LOCK_MS = 5 * MINUTE;
/**
 * A lock ends when the device's clock is moved on, so it cannot be the only limit. After this many
 * wrong tries in all, only the server can check this person's PIN here.
 */
const MAX_WRONG_PINS = 10;
/** The same as on the server, so that an approval works alike with and without internet. */
const APPROVAL_MS = 5 * MINUTE;
const FEATURES = '$features';

export interface SignedInPerson {
  readonly staffId: string;
  readonly name: string;
  readonly role: string;
  readonly permissions: readonly string[];
}
export interface Approval {
  readonly staffId: string;
  readonly action: string;
  /** The one record it is for. `save` uses this id. */
  readonly recordId: string;
  readonly pass: string;
  readonly expiresAt: number;
}
export interface LocalRecord {
  readonly id: string;
  readonly kind: string;
  readonly body: unknown;
  readonly madeAt: string;
  readonly staffId: string;
  readonly state: OutboxRow['state'];
  /** When the server answered, by this device's own clock. */
  readonly sentAt?: number;
  /** What the server answered: saved, review, held or dismissed, and why. */
  readonly outcome?: OutboxRow['outcome'];
  /** Made on another device and taken in here by QR. */
  readonly received?: true;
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
  /** Refused by the server, or unreadable, and nobody has marked it as seen. Still here. */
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

interface SealedPerson extends OfflinePerson {
  readonly pass: string;
  readonly expiresAt: number;
  readonly check: number;
}
interface Features {
  readonly docks: Readonly<Record<string, boolean>>;
  /** Left out on a device that saved it before there was such a thing. */
  readonly finishes?: readonly string[];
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
const isSameRecord = (a: OutboxRow, b: OutboxRow) =>
  a.tenantId === b.tenantId && a.id === b.id && isSameSeal(a.sealed, b.sealed);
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
  /**
   * What the server answered but could not be written down yet: the disk is full. By `seq`, with
   * the row it is about, because the numbers start again if someone clears the browser meanwhile.
   */
  const unwritten = new Map<
    number,
    {
      readonly about: OutboxRow;
      readonly answer: Pick<OutboxRow, 'state' | 'sentAt' | 'outcome'>;
    }
  >();
  const isAnswered = (row: OutboxRow) => {
    const about = unwritten.get(row.seq)?.about;
    return about !== undefined && isSameRecord(about, row);
  };
  let triedUnreadable = false;
  const listeners = new Set<() => void>();
  const recordListeners = new Set<() => void>();
  const answerListeners = new Set<() => void>();

  const tell = (all: ReadonlySet<() => void>) => {
    for (const listener of all) {
      try {
        listener();
      } catch (err) {
        // A mistake in a screen must not look like a record that was not saved.
        globalThis.reportError?.(err);
      }
    }
  };

  const publish = (change: Partial<OfflineStatus>) => {
    const next = { ...status, ...change };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    tell(listeners);
  };

  const write = <T>(work: (stores: Stores) => Promise<T>): Promise<T> =>
    store.run('readwrite', work);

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
    return write(async (stores) => {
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

  /**
   * The browser no longer belongs to this restaurant. Leaves everything alone, and says false, if
   * another one has set it up since: an answer can arrive late.
   */
  async function forget(expected: DeviceRow): Promise<boolean> {
    if (person?.deviceId === expected.deviceId) person = undefined;
    const gone = await write(async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return true;
      if (row.tenantId !== expected.tenantId || row.deviceId !== expected.deviceId) return false;
      await forgetTenant(stores, row.tenantId);
      await ask(stores.device.delete('this'));
      return true;
    });
    if (gone) attention = 0;
    return gone;
  }

  /**
   * The app was told that this device was removed. The server says so only once, so the screen that
   * heard it passes it on: keys, people and copies go, unsent records stay sealed.
   */
  async function deviceRemoved(): Promise<void> {
    person = undefined;
    const row = await store.run('readonly', readDevice);
    if (row !== undefined && (await forget(row))) removed = true;
    await updateStatus(true);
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

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Answer<T>> {
    let res: Response;
    let answer: unknown;
    try {
      res = await send(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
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
    if (res.status < 500) tell(answerListeners);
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
  async function noticeRemoval(
    answer: { code: string | undefined },
    row: DeviceRow | undefined,
  ): Promise<void> {
    if (answer.code === 'DEVICE_REQUIRED') needsSetup = true;
    if (answer.code !== 'DEVICE_REMOVED') return;
    if (row === undefined || (await forget(row))) removed = true;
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

  /** Never fails: what it follows, such as saving a record, has already happened. */
  async function updateStatus(tellOthers = false): Promise<void> {
    if (closed) return;
    tell(recordListeners);
    try {
      await readStatus();
      if (tellOthers) channel?.postMessage('changed');
    } catch {
      // Shown late. The next change or refresh, at most a minute away, looks again.
    }
  }

  async function readStatus(): Promise<void> {
    const read = await store.run('readonly', async (stores) => {
      const row = await readDevice(stores);
      const all = stores.outbox.index('state');
      const countOf = (tenantId: string, state: string) =>
        ask(all.count(IDBKeyRange.only([tenantId, state])));
      const total = await ask(stores.outbox.count());
      if (row === undefined) return { row, leftBehind: total, waiting: 0, stuck: 0 };
      const waiting = await countOf(row.tenantId, 'waiting');
      const stuck = await countOf(row.tenantId, 'stuck');
      const done = (await countOf(row.tenantId, 'sent')) + (await countOf(row.tenantId, 'seen'));
      return { row, waiting, stuck, leftBehind: total - waiting - stuck - done };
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
  }

  // --- copies of the server's data -----------------------------------------------------------

  /** Keeps a copy, such as the menu, to show without the internet. Replaces the last one. */
  async function saveCopy(name: string, value: unknown): Promise<void> {
    await putCopy(await device(), name, value);
  }

  async function putCopy(row: DeviceRow, name: string, value: unknown): Promise<void> {
    const { tenantId } = row;
    const sealed = await sealFor(row, place(tenantId, 'copies', name), value);
    await write(async (stores) => {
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

  /**
   * A small value of this device itself, such as the last number it gave out. `change` gets what is
   * there and answers what to keep. Two tabs at once take turns: `change` may be asked again.
   */
  async function changeCopy<T>(name: string, change: (now: T | undefined) => T): Promise<T> {
    for (;;) {
      const row = await device();
      const { tenantId } = row;
      const read = (stores: Stores) =>
        ask<CopyRow | undefined>(stores.copies.get([tenantId, name]));
      const before = await store.run('readonly', read);
      const where = place(tenantId, 'copies', name);
      const next = change(before && (await unseal<T>(row.keys, where, before.sealed)));
      const sealed = await sealFor(row, where, next);
      const kept = await write(async (stores) => {
        await sameDevice(stores, row);
        const latest = await read(stores);
        const same =
          before === undefined || latest === undefined
            ? before === latest
            : isSameSeal(before.sealed, latest.sealed);
        if (same) await ask(stores.copies.put({ tenantId, name, sealed } satisfies CopyRow));
        return same;
      });
      if (kept) return next;
    }
  }

  /** What one person's screens loaded. The role is in it: with another role they start with none. */
  const viewsOf = (staffId: string) => `view/${staffId}/`;
  const viewName = ({ staffId, role }: SignedInPerson, name: string) =>
    `${viewsOf(staffId)}${role}/${name}`;

  /** The device, if `staffId` is still the one who is signed in here. */
  async function deviceOf(staffId: string) {
    const row = await device();
    const who = current(row);
    if (who?.staffId !== staffId) throw new OfflineError('PIN_REQUIRED');
    return { row, who };
  }

  /**
   * Keeps what a screen loaded for this person, to show it to them, and to nobody else, without the
   * internet. Refused if someone else has signed in since it was asked for.
   */
  async function saveView(
    staffId: string,
    name: string,
    value: unknown,
    savedAt = clock(),
  ): Promise<void> {
    const { row, who } = await deviceOf(staffId);
    await putCopy(row, viewName(who, name), { value, savedAt });
  }

  async function readView<T>(
    staffId: string,
    name: string,
  ): Promise<{ readonly value?: T; readonly savedAt: number } | undefined> {
    const { who } = await deviceOf(staffId);
    return readCopy(viewName(who, name));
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
    const { idleLockMinutes } = state;
    const known = await store.run('readonly', (stores) =>
      ask<PersonRow[]>(stores.people.getAll(ofTenant(tenantId))),
    );
    const changes: { readonly before: PersonRow; readonly next?: PersonRow }[] = [];
    /** Gone, or with other rights: what their screens showed goes too. */
    const rightsChanged: string[] = [];
    for (const before of known) {
      const { staffId, sealed } = before;
      const old = await unseal<SealedPerson>(row.keys, personPlace(tenantId, staffId), sealed);
      const now = state.people.find((p) => p.id === staffId);
      if (old === undefined || now?.pinMark !== old.pinMark || old.expiresAt <= serverMs) {
        changes.push({ before });
        rightsChanged.push(staffId);
        continue;
      }
      if (old.role !== now.role) rightsChanged.push(staffId);
      const next: SealedPerson = { ...old, ...now };
      const resealed = await sealFor(row, personPlace(tenantId, staffId), next);
      changes.push({ before, next: { tenantId, staffId, sealed: resealed } });
    }
    const { docks, finishes = [] } = state;
    const features: Features = { docks, finishes, savedAt: serverMs };
    const sealed = await sealFor(row, place(tenantId, 'copies', FEATURES), features);

    const gone: string[] = [];
    await write(async (stores) => {
      // Another tab may have signed someone in since we looked, with a new key or a new entry for
      // this person. Those are newer than the answer we have, so they stay.
      const latest = await sameDevice(stores, row);
      const clockOffsetMs = serverMs - clock();
      const fresh: DeviceRow = { ...latest, idleLockMinutes, clockOffsetMs, latestMs: serverMs };
      await ask(stores.device.put(fresh, 'this'));
      for (const { before, next } of changes) {
        const key = [tenantId, before.staffId];
        const now = await ask<PersonRow | undefined>(stores.people.get(key));
        if (now === undefined || !isSameSeal(now.sealed, before.sealed)) continue;
        if (next !== undefined) await ask(stores.people.put(next));
        else {
          await ask(stores.people.delete(key));
          gone.push(before.staffId);
        }
      }
      await ask(stores.copies.put({ tenantId, name: FEATURES, sealed } satisfies CopyRow));
      for (const staffId of rightsChanged) {
        const from = viewsOf(staffId);
        const views = IDBKeyRange.bound([tenantId, from], [tenantId, `${from}\uffff`]);
        await ask(stores.copies.delete(views));
      }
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
        const idleMs = idleLockMinutes * MINUTE;
        person = { ...person, name, role, permissions, idleMs };
      }
    }
  }

  /**
   * Call right after `POST /api/staff-session` said yes. Prepares this device, and this person's
   * PIN, for working without the internet.
   */
  async function signedIn(input: { staffId: string; pin: string }): Promise<SignedInPerson> {
    const before = await store.run('readonly', readDevice);
    const answer = await call<OfflineStart>('POST', '/api/offline/start');
    if (!answer.ok) {
      await noticeRemoval(answer, before);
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

    const row = await write(async (stores) => {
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
    await write(async (stores) => {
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

  /**
   * Asks the server about a PIN. Undefined when it did not answer, or could not: only then may the
   * device check the PIN itself, because it cannot tell every wrong PIN.
   */
  async function askAboutPin<T>(path: string, body: unknown): Promise<T | undefined> {
    const row = await store.run('readonly', readDevice);
    const answer = await call<T>('POST', path, body, PIN_TIMEOUT_MS);
    if (answer.ok) return answer.body;
    const { http, code, retryAfterMs } = answer;
    if (http === undefined || http >= 500) return undefined;
    await noticeRemoval(answer, row);
    await updateStatus(true);
    if (http === 429) throw new OfflineError('PIN_LOCKED', Math.ceil((retryAfterMs ?? 0) / 1000));
    if (code === 'PIN_INCORRECT') throw new OfflineError('PIN_INCORRECT');
    if (code === 'FORBIDDEN') throw new OfflineError('NOT_ALLOWED');
    if (code === 'DEVICE_REQUIRED' || code === 'DEVICE_REMOVED') {
      throw new OfflineError('NOT_SET_UP');
    }
    throw new OfflineError('NO_ANSWER');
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
    const readTries = async (stores: Stores): Promise<TriesRow> =>
      (await ask<TriesRow | undefined>(stores.tries.get([tenantId, staffId]))) ?? {
        tenantId,
        staffId,
        failed: 0,
        lockedUntil: 0,
        wrong: 0,
      };
    const secondsUntil = (ms: number, nowMs: number) => Math.ceil((ms - nowMs) / 1000);

    const refusal = await write(async (stores) => {
      const nowMs = timeOn(await sameDevice(stores, row));
      const before = await readTries(stores);
      if (before.wrong >= MAX_WRONG_PINS) throw new OfflineError('PIN_NEEDS_INTERNET');
      if (before.lockedUntil > nowMs) {
        throw new OfflineError('PIN_LOCKED', secondsUntil(before.lockedUntil, nowMs));
      }
      const failed = (before.lockedUntil > 0 ? 0 : before.failed) + 1;
      const wrong = before.wrong + 1;
      const lockedUntil = failed >= PIN_TRIES_BEFORE_LOCK ? nowMs + PIN_LOCK_MS : 0;
      await ask(stores.tries.put({ ...before, failed, wrong, lockedUntil } satisfies TriesRow));
      if (wrong >= MAX_WRONG_PINS) return new OfflineError('PIN_NEEDS_INTERNET');
      return lockedUntil > 0
        ? new OfflineError('PIN_LOCKED', secondsUntil(lockedUntil, nowMs))
        : new OfflineError('PIN_INCORRECT');
    });
    if ((await pinCheck(tenantId, staffId, input.pin)) !== found.check) throw refusal;
    await write(async (stores) => {
      const before = await readTries(stores);
      // Takes back only this try. The earlier wrong ones count until the server checks the PIN.
      const wrong = Math.max(0, before.wrong - 1);
      await ask(stores.tries.put({ ...before, failed: 0, lockedUntil: 0, wrong }));
    });
    return found;
  }

  /**
   * A PIN when the internet may be gone. The server checks it if it answers, and the person is then
   * signed in there too. Otherwise this device does, for someone who used it in the last 14 days.
   */
  async function signInOffline(input: {
    staffId: string;
    pin: string;
    /** Told when the server itself said yes, so it now holds this person and nobody before. */
    accepted?: () => void;
  }): Promise<SignedInPerson> {
    const { staffId, pin } = input;
    if ((await askAboutPin('/api/staff-session', { staffId, pin })) !== undefined) {
      input.accepted?.();
      try {
        return await signedIn(input);
      } catch (err) {
        // The internet went away in between.
        if (!(err instanceof OfflineError) || err.code !== 'NO_ANSWER') throw err;
      }
    }
    const row = await deviceNow();
    return enter(row, await checkPin(row, input));
  }

  /**
   * A manager's PIN on someone else's screen, for one action on one record. Give the answer to
   * `save` with that record, within 5 minutes. Pass the record's id if it has one already. The
   * server checks the PIN if it answers, this device otherwise.
   */
  async function approve(input: {
    staffId: string;
    pin: string;
    action: string;
    recordId?: string;
  }): Promise<Approval> {
    const { staffId, pin, action } = input;
    const recordId = (input.recordId ?? crypto.randomUUID()).toLowerCase();
    const { tenantId } = await device();
    const answer = await askAboutPin<OfflineApproval>('/api/offline/approve', {
      staffId,
      pin,
      action,
      recordId,
    });
    if (answer !== undefined) {
      // The PIN was right, so earlier wrong tries no longer matter. Not worth failing for.
      await write((stores) => ask(stores.tries.delete([tenantId, answer.staffId]))).catch(
        () => undefined,
      );
      const expiresAt = Date.parse(answer.expiresAt);
      return { staffId: answer.staffId, action, recordId, pass: answer.pass, expiresAt };
    }
    const row = await deviceNow();
    const found = await checkPin(row, input);
    if (!found.permissions.includes(action)) throw new OfflineError('NOT_ALLOWED');
    const expiresAt = timeOn(row) + APPROVAL_MS;
    return { staffId: found.id, action, recordId, pass: found.pass, expiresAt };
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

  /** Someone is signed in here, and these kinds of records may be saved now. */
  async function readyFor(kinds: readonly string[], staffId?: string) {
    const row = await device();
    // Another window has made this browser a device of a different restaurant since the PIN.
    if (person !== undefined && person.tenantId !== row.tenantId) {
      throw new OfflineError('NOT_THIS_RESTAURANT');
    }
    const who = current(row);
    if (who === undefined || (staffId !== undefined && who.staffId !== staffId)) {
      throw new OfflineError('PIN_REQUIRED');
    }
    const nowMs = timeOn(row);
    const copy = await readCopy<Features>(FEATURES);
    const features = featuresAt(copy, nowMs);
    if (features.state === 'expired') throw new OfflineError('FEATURES_EXPIRED');
    const isOff = (kind: string) =>
      features.docks[kind.slice(0, kind.indexOf('.'))] === false &&
      copy?.finishes?.includes(kind) !== true;
    if (kinds.some(isOff)) {
      throw new OfflineError('DOCK_OFF');
    }
    return { row, who, nowMs };
  }

  /**
   * Saves a new record on this device. When this resolves, the record is on the disk and will
   * reach the server once. If it rejects, nothing was saved: say so on the screen. Pass your own
   * `id` when a tap may be repeated: the same id and content are saved once. Pass `as`, the person
   * whose screen it is, and nothing is saved if someone else has entered their PIN since.
   */
  async function save(
    kind: string,
    body: unknown,
    extra: {
      id?: string;
      approval?: Approval;
      fromRequest?: true;
      tenantId?: string;
      as?: string;
    } = {},
  ): Promise<{ id: string }> {
    const { row, who, nowMs } = await readyFor([kind], extra.as);
    const { tenantId } = row;
    if (extra.tenantId !== undefined && extra.tenantId !== tenantId) {
      throw new OfflineError('NOT_THIS_RESTAURANT');
    }
    const { approval } = extra;
    const id = (extra.id ?? approval?.recordId ?? crypto.randomUUID()).toLowerCase();
    if (approval !== undefined && approval.recordId !== id) throw new OfflineError('NOT_ALLOWED');
    const record: SealedRecord = {
      id,
      kind,
      madeAt: new Date(nowMs).toISOString(),
      pass: who.pass,
      ...(approval !== undefined ? { approvalPass: approval.pass } : {}),
      ...(extra.fromRequest === true ? { fromRequest: true } : {}),
      body: JSON.stringify(body),
      staffId: who.staffId,
    };
    if (bytesOf(JSON.stringify(record)) > MAX_RECORD_BYTES) throw new OfflineError('TOO_LARGE');
    const where = place(tenantId, 'outbox', id);
    const sealed = await sealFor(row, where, record);

    const earlier = await write(async (stores) => {
      const latest = await sameDevice(stores, row);
      const found = await ask<OutboxRow | undefined>(
        stores.outbox.index('record').get([tenantId, id]),
      );
      if (found !== undefined) return found;
      if (approval !== undefined && approval.expiresAt < nowMs) {
        throw new OfflineError('APPROVAL_EXPIRED');
      }
      const added: Omit<OutboxRow, 'seq'> = { tenantId, id, state: 'waiting', sealed };
      await ask(stores.outbox.add(added));
      const latestMs = Math.max(latest.latestMs, nowMs);
      await ask(stores.device.put({ ...latest, latestMs }, 'this'));
      return undefined;
    });
    if (earlier !== undefined) {
      const old = await unseal<SealedRecord>(row.keys, where, earlier.sealed);
      if (old?.kind !== kind || old.body !== record.body) throw new OfflineError('ID_IN_USE');
    }
    // The record is on the disk. Nothing from here on may make this fail: it would be made twice.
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
    for (const { id, state, sentAt, outcome, sealed, received } of rows) {
      const r = await unseal<SealedRecord>(row.keys, place(row.tenantId, 'outbox', id), sealed);
      if (r === undefined || (kind !== undefined && r.kind !== kind)) continue;
      out.push({
        id,
        kind: r.kind,
        body: JSON.parse(r.body) as unknown,
        madeAt: r.madeAt,
        staffId: r.staffId,
        state,
        ...(sentAt !== undefined ? { sentAt: sentAt - row.clockOffsetMs } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(received === true ? { received } : {}),
      });
    }
    return out;
  }

  /**
   * Someone has looked at a record that the server refused. It stays on this device, and no longer
   * counts as something to do.
   */
  async function markSeen(id: string): Promise<void> {
    await write(async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) throw new OfflineError('NOT_SET_UP');
      const found = await ask<OutboxRow | undefined>(
        stores.outbox.index('record').get([row.tenantId, id.toLowerCase()]),
      );
      if (found?.state !== 'stuck') return;
      await ask(stores.outbox.put({ ...found, state: 'seen', seen: true } satisfies OutboxRow));
    });
    await updateStatus(true);
  }

  // --- handing records to another device --------------------------------------------------------

  // Fetched when it is used, so that it is not in the first load. The service worker keeps it for when
  // there is no internet.
  const handoffs = async () =>
    (await import('./handoff')).createHandoffs({
      ...{ store, device, readyFor, sameDevice, sealFor, write, timeOn },
    });

  /** Adds records from another device to this one. The same rules as `save`, for all or none. */
  async function takeIn(
    tenantId: string,
    records: readonly TakeIn[],
  ): Promise<{ added: readonly string[] }> {
    const added = await (await handoffs()).takeIn(tenantId, records);
    // On the disk from here on, as in `save`.
    lastTouch = clock();
    await updateStatus(true);
    soon(0);
    return { added };
  }

  // --- sending ------------------------------------------------------------------------------

  type Sent = 'done' | 'more' | { retryAfterMs?: number };

  async function sendBatch(limit: number): Promise<Sent> {
    const found = await store.run('readonly', async (stores) => {
      const row = await readDevice(stores);
      if (row === undefined) return undefined;
      const waiting = await ask<OutboxRow[]>(
        stores.outbox
          .index('state')
          .getAll(IDBKeyRange.only([row.tenantId, 'waiting']), limit + unwritten.size),
      );
      return { row, rows: waiting.filter((r) => !isAnswered(r)).slice(0, limit) };
    });
    if (found === undefined) return 'done';
    if (found.rows.length === 0) {
      await writeAnswers();
      return 'done';
    }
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
      const { kind, madeAt, pass, approvalPass, approvedAt, fromRequest, body } = r;
      const record: SyncRecord = {
        id,
        kind,
        madeAt,
        pass,
        ...(approvalPass !== undefined ? { approvalPass } : {}),
        ...(approvedAt !== undefined ? { approvedAt } : {}),
        ...(fromRequest === true ? { fromRequest } : {}),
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
        await noticeRemoval(answer, row);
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
    for (const about of rows) {
      const result = byId.get(about.id);
      if (result === undefined || result.status === 'retry') continue;
      const { status: answered, reason } = result;
      unwritten.set(about.seq, {
        about,
        answer: {
          state: answered === 'refused' ? 'stuck' : 'sent',
          sentAt,
          outcome: { status: answered, ...(reason !== undefined ? { reason } : {}) },
        },
      });
    }
    await writeAnswers();
    await updateStatus(true);
    return next;
  }

  /**
   * Marks records as answered. If that fails, usually because the disk is full, the answers stay in
   * memory for the next time, and sending goes on with the records after them. If the page closes
   * first they are sent again, which the server recognises.
   */
  async function writeAnswers(): Promise<void> {
    if (unwritten.size === 0) return;
    const answers = [...unwritten];
    try {
      await write(async (stores) => {
        for (const [seq, { about, answer }] of answers) {
          const latest = await ask<OutboxRow | undefined>(stores.outbox.get(seq));
          if (latest?.state !== 'waiting' || !isSameRecord(about, latest)) continue;
          const state =
            answer.state === 'stuck' && latest.seen === true ? ('seen' as const) : answer.state;
          await ask(stores.outbox.put({ ...latest, ...answer, state } satisfies OutboxRow));
        }
      });
    } catch {
      return;
    }
    for (const [seq] of answers) unwritten.delete(seq);
  }

  /**
   * A record that the server could not read may be fine: the app can be newer than the server for a
   * moment. Such records wait apart, and go out again once each time the app starts and later on.
   */
  async function retryUnreadable(expected: DeviceRow): Promise<void> {
    await write(async (stores) => {
      const row = await sameDevice(stores, expected);
      const sentBefore = triedUnreadable ? timeOn(row) - UNREADABLE_RETRY_MS : Infinity;
      const refused: OutboxRow[] = [];
      for (const state of ['stuck', 'seen']) {
        const range = IDBKeyRange.only([row.tenantId, state]);
        refused.push(...(await ask<OutboxRow[]>(stores.outbox.index('state').getAll(range))));
      }
      for (const { outcome, sentAt = 0, ...row } of refused) {
        if (outcome?.reason !== 'unreadable' || sentAt > sentBefore) continue;
        await ask(stores.outbox.put({ ...row, state: 'waiting' } satisfies OutboxRow));
      }
    });
    triedUnreadable = true;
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

  /** Learns what changed, then sends what waits. A full disk stops neither the asking nor that. */
  async function refresh(): Promise<void> {
    const row = await noteTime().catch(() => store.run('readonly', readDevice));
    if (row !== undefined) {
      const answer = await call<OfflineState>('GET', '/api/offline/state');
      if (!answer.ok) await noticeRemoval(answer, row);
      else {
        const { tenantId, deviceId } = answer.body;
        if (tenantId !== row.tenantId) await forget(row);
        else if (deviceId === row.deviceId) {
          // What cannot be written now is asked for again in a minute.
          await takeState(row, answer.body).catch(() => undefined);
          await retryUnreadable(row).catch(() => undefined);
        }
        // A new device of the same restaurant: the next PIN sign-in sorts it out.
        await sync();
      }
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
    deviceRemoved,
    person: whoIsIn,
    /** Someone is using the screen without saving anything. */
    touch() {
      lockIfIdle();
      if (person !== undefined) lastTouch = clock();
    },
    lock: () => void (person = undefined),
    save,
    records,
    markSeen,
    /** Told after anything about the records on this device may have changed, also in another tab. */
    watchRecords(listener: () => void) {
      recordListeners.add(listener);
      return () => void recordListeners.delete(listener);
    },
    /** Told each time the server answers, whatever it says. */
    onAnswer(listener: () => void) {
      answerListeners.add(listener);
      return () => void answerListeners.delete(listener);
    },
    /** The server's time, as this device knows it. */
    time: async () => timeOn(await device()),
    /** For `@flicker/station/qr`, which turns this into codes and back. */
    handOver: async (ids: readonly string[]) => (await handoffs()).handOver(ids),
    openHandoff: async (sealed: Uint8Array) => (await handoffs()).open(sealed),
    takeIn,
    /** The restaurant that this browser belongs to now. Pass it to `save` if time goes by between. */
    restaurant: async () => (await device()).tenantId,
    saveCopy,
    readCopy,
    changeCopy,
    saveView,
    readView,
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
export { OfflineError, type OfflineErrorCode } from './errors';
export type { Handoff, HandoffRecord, TakeIn };
export type OfflineClient = ReturnType<typeof createOfflineClient>;
