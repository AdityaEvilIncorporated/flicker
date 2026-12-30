import type { ForKitchen } from '@flicker/schemas';
import type { Approval, LocalRecord, SignedInPerson } from '@flicker/station/offline';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useDockId } from './live';
import { callServer } from './server';

// Runs in the browser. Nothing here may import server code.

/** A record that this device saved, and what became of it. */
export type DeviceRecord = LocalRecord;
/** A manager's PIN for one record. Give it to `save` with that record within 5 minutes. */
export type DeviceApproval = Approval;
/** Someone whose PIN this device can check by itself. */
export type KnownPerson = SignedInPerson;
interface AskApproval {
  readonly staffId: string;
  readonly pin: string;
  readonly action: string;
  /** The id that the record will be saved under. */
  readonly recordId: string;
}

/**
 * What the app gives docks of the device it runs on, for the one person who is signed in: every call
 * fails with `PIN_REQUIRED` once someone else is. A browser that is no device of the restaurant,
 * such as an owner's own computer, has none.
 */
export interface Device {
  save(kind: string, body: unknown, id: string, approval?: DeviceApproval): Promise<void>;
  /** Everyone who may sign in here without internet. */
  people(): Promise<readonly KnownPerson[]>;
  approve(input: AskApproval): Promise<DeviceApproval>;
  records(): Promise<readonly DeviceRecord[]>;
  /** What this person's screens loaded, and when they asked for it. */
  keep(name: string, value: unknown, askedAt: number): Promise<void>;
  kept<T>(name: string): Promise<{ readonly value?: T; readonly savedAt: number } | undefined>;
  /** A value of the device, whoever uses it. Two tabs that change it take turns. */
  change<T>(name: string, change: (now: T | undefined) => T): Promise<T>;
  /** What the docks say their records mean for the cook. */
  forKitchen(): Promise<ForKitchen>;
  /** The server's time, as this device knows it. */
  time(): Promise<number>;
  /** Whether the server answered last time. */
  online(): boolean;
  /** Records of the restaurant that wait for a decision by staff, as of the last contact. */
  attention(): number;
  subscribe(listener: () => void): () => void;
  watchRecords(listener: () => void): () => void;
}

const DeviceContext = createContext<Device | undefined>(undefined);
export const DeviceProvider = DeviceContext.Provider;

/** For the dock kit itself. Screens use the hooks below. */
export const useWholeDevice = () => useContext(DeviceContext);

const nothing = () => () => undefined;

function subscribeBrowser(changed: () => void) {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}

/** Whether there is a connection to the server, as far as this device knows. */
export function useOnline(): boolean {
  const device = useWholeDevice();
  const connected = useSyncExternalStore(subscribeBrowser, () => navigator.onLine);
  const answers = useSyncExternalStore(
    device?.subscribe ?? nothing,
    () => device?.online() ?? true,
  );
  return connected && answers;
}

/** The part of the device that belongs to one dock. */
export interface DockDevice {
  /**
   * Saves one of this dock's records on the device, to be sent by itself. When it resolves the
   * record is on the disk. When it fails nothing was saved: show `deviceProblem(error)`. Make the
   * `id` when the form opens, so that a second tap saves nothing more.
   */
  save(kind: string, body: unknown, id: string, approval?: DeviceApproval): Promise<void>;
  /** Who can approve this here without internet: they entered their PIN here in the last 14 days. */
  approvers(action: string): Promise<readonly KnownPerson[]>;
  /** Checks a manager's PIN, by the server if it answers. When it fails show `deviceProblem(error)`. */
  approve(input: AskApproval): Promise<DeviceApproval>;
  /** This dock's records on this device, oldest first. */
  records(): Promise<readonly DeviceRecord[]>;
  /** A small value of this dock on this device, such as the last number it gave out. */
  change<T>(name: string, change: (now: T | undefined) => T): Promise<T>;
  time(): Promise<number>;
  /** False when it is known that the server cannot be reached. True may turn out wrong. */
  online(): boolean;
}

/** Undefined in a browser that keeps no records, such as an owner's own computer. */
export function useDevice(): DockDevice | undefined {
  const device = useWholeDevice();
  const dockId = useDockId();
  return useMemo(() => {
    if (!device || dockId === undefined) return undefined;
    const isMine = (kind: string) => kind.startsWith(`${dockId}.`);
    return {
      async save(kind, body, id, approval) {
        if (!isMine(kind)) throw new Error(`${dockId} cannot save ${kind}`);
        await device.save(kind, body, id, approval);
      },
      approvers: async (action) =>
        (await device.people()).filter((p) => p.permissions.includes(action)),
      approve: (input) => device.approve(input),
      records: async () => (await device.records()).filter((r) => isMine(r.kind)),
      change: (name, change) => device.change(`dock/${dockId}/${name}`, change),
      time: () => device.time(),
      online: () => navigator.onLine && device.online(),
    };
  }, [device, dockId]);
}

const NONE: readonly DeviceRecord[] = [];

type IsWanted = (kind: string) => boolean;

/** The records of these kinds on this device, kept up to date. `isWanted` stays the same function. */
export function useRecordsOf(isWanted: IsWanted | undefined): readonly DeviceRecord[] | undefined {
  const device = useWholeDevice();
  const [records, setRecords] = useState<readonly DeviceRecord[]>();
  useEffect(() => {
    if (!device || !isWanted) return undefined;
    let last = 0;
    let gone = false;
    const read = () => {
      const turn = ++last;
      device.records().then(
        (every) => {
          if (gone || turn !== last) return;
          const all = every.filter((r) => isWanted(r.kind));
          // The same as before, as after a look each minute: nothing to draw again.
          setRecords((was) => (JSON.stringify(was) === JSON.stringify(all) ? was : all));
        },
        () => !gone && setRecords((was) => was ?? NONE),
      );
    };
    read();
    const stop = device.watchRecords(read);
    return () => {
      gone = true;
      stop();
    };
  }, [device, isWanted]);
  return device && isWanted ? records : NONE;
}

function useMine(): IsWanted | undefined {
  const dockId = useDockId();
  return useMemo(
    () => (dockId === undefined ? undefined : (kind: string) => kind.startsWith(`${dockId}.`)),
    [dockId],
  );
}

/**
 * This dock's records on this device, kept up to date. `undefined` while reading. They are all here:
 * those not sent yet (`waiting`), those the server refused (`stuck`, and `seen` once someone has
 * looked), and for a few days those it took (`sent`).
 */
export const useDeviceRecords = (): readonly DeviceRecord[] | undefined => useRecordsOf(useMine());

/** A record on the server that staff should look at. */
export interface OpenRecord {
  readonly id: string;
  readonly kind: string;
  /** held: not applied until a manager decides. review: applied, and staff should look. */
  readonly status: 'held' | 'review';
  readonly reason: string | null;
  readonly staffId: string | null;
  readonly madeAt: string;
  readonly body: unknown;
}

const NO_OPEN: readonly OpenRecord[] = [];
const OPEN_PATH = '/api/sync/records';

function parsed(body: string | null): unknown {
  try {
    return body === null ? undefined : JSON.parse(body);
  } catch {
    return undefined;
  }
}

/**
 * This dock's records, of any device, that the server holds or wants staff to look at. The server is
 * asked only when something is open, because every request counts. Without internet it is what was
 * open the last time, together with what this device was told when it sent its own.
 */
export function useOpenRecords(): readonly OpenRecord[] {
  const dockId = useDockId();
  return useOpenOf(dockId, useMine(), useDeviceRecords());
}

/** The same for other kinds, of which `records` are on this device. `name` is for what is kept. */
export function useOpenOf(
  name: string | undefined,
  isWanted: IsWanted | undefined,
  records: readonly DeviceRecord[] | undefined,
): readonly OpenRecord[] {
  const device = useWholeDevice();
  const online = useOnline();
  const attention = useSyncExternalStore(
    device?.subscribe ?? nothing,
    () => device?.attention() ?? 1,
  );
  const [answer, setAnswer] = useState<{ at: number; open: readonly OpenRecord[] }>();

  const told = useMemo(
    () =>
      (records ?? NONE).filter(
        (r) =>
          r.state === 'sent' && (r.outcome?.status === 'held' || r.outcome?.status === 'review'),
      ),
    [records],
  );
  const toldKey = told.map((r) => r.id).join();
  const ask = online && (attention > 0 || toldKey !== '');

  useEffect(() => {
    if (!ask || name === undefined || !isWanted) return undefined;
    let gone = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      const at = Date.now();
      callServer<{ records: (Omit<OpenRecord, 'body'> & { body: string | null })[] }>(OPEN_PATH, {
        background: true,
      }).then(
        (all) => {
          if (gone) return;
          const open = all.records
            .filter((r) => isWanted(r.kind))
            .map((r) => ({ ...r, body: parsed(r.body) }));
          setAnswer({ at, open });
          void device?.keep(`${OPEN_PATH}#${name}`, open, at).catch(() => undefined);
        },
        () => undefined,
      );
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', load);
    };
  }, [ask, attention, toldKey, name, isWanted, device]);

  // Without internet, what was open the last time.
  useEffect(() => {
    if (online || !device || name === undefined) return undefined;
    let gone = false;
    device.kept<readonly OpenRecord[]>(`${OPEN_PATH}#${name}`).then(
      (kept) => {
        if (gone || kept?.value === undefined) return;
        const { savedAt: at, value: open } = kept;
        setAnswer((now) => now ?? { at, open });
      },
      () => undefined,
    );
    return () => void (gone = true);
  }, [online, device, name]);

  return useMemo(() => {
    const { at = 0, open = NO_OPEN } =
      device && attention === 0 && toldKey === '' ? {} : (answer ?? {});
    // The server's list is newer than what this device was told, once it was asked after that.
    const own = told
      .filter((r) => (r.sentAt ?? 0) >= at && !open.some((o) => o.id === r.id))
      .map(({ id, kind, staffId, madeAt, body, outcome }): OpenRecord => {
        const status = outcome?.status === 'held' ? 'held' : 'review';
        return { id, kind, status, staffId, madeAt, body, reason: outcome?.reason ?? null };
      });
    return own.length + open.length === 0 ? NO_OPEN : [...open, ...own];
  }, [answer, told, toldKey, attention, device]);
}

const PROBLEMS: Record<string, string> = {
  STORAGE_FULL:
    'This device is full, so nothing was saved. Delete photos or apps to free some space, then try again.',
  NOT_THIS_RESTAURANT:
    'Nothing was saved: another window has set this browser up for a different restaurant.',
  PIN_REQUIRED: 'Nothing was saved. Enter your PIN again, then try once more.',
  FEATURES_EXPIRED:
    'Nothing was saved. This device was offline for 14 days: connect to the internet first.',
  DOCK_OFF: 'That feature is switched off, so nothing was saved.',
  TOO_LARGE: 'That is too much to save at once without internet. Nothing was saved. Split it.',
  NOT_SET_UP: 'This browser is not set up for staff, so nothing was saved.',
  PIN_INCORRECT: 'Wrong PIN. Try again.',
  PIN_LOCKED: 'Too many wrong PINs. Wait 5 minutes, then try again.',
  PIN_NEEDS_INTERNET: 'Too many wrong PINs. This PIN can be used here again with internet.',
  NOT_KNOWN_HERE:
    'Without internet this device knows only people who signed in here in the last 14 days.',
  NOT_ALLOWED: 'That person cannot approve this.',
  APPROVAL_EXPIRED: 'That took too long. Enter the PIN again.',
  ID_IN_USE: 'This device already saved this with something else in it. Check it before you go on.',
};

/** Why the device saved nothing, in words for the person at the screen. */
export const deviceProblem = (error: unknown): string =>
  PROBLEMS[(error as { code?: string } | undefined)?.code ?? ''] ??
  'This device could not save it. Nothing was saved. Try again.';

const REASONS: Record<string, string> = {
  accepted_differently:
    'Someone else accepted this diner’s order differently. Theirs counts, and this one stays here.',
  approval_missing: 'It needs a manager’s PIN.',
  device_removed: 'The device that made it was removed.',
  dock_off: 'That feature is switched off.',
  failed: 'The server could not apply it.',
  invalid: 'The server could not understand it.',
  kind_unknown: 'The server does not know this kind of record yet.',
  missing_record: 'What it belongs to is not there.',
  printed_twice: 'This slip was printed in two places. Check that it is not made twice.',
  not_allowed: 'The person is not allowed to do this now.',
  person_left: 'The person who made it no longer works here.',
  person_unknown: 'It cannot be told who made it.',
  pin_changed: 'The person who made it has a new PIN.',
  read_only:
    'It was made while this feature was read-only. It is kept here, and a manager can save it once the feature works again.',
  unreadable: 'It could not be read. It is sent again later.',
  wrong_time: 'The device’s clock was wrong.',
  a_code: 'It was taken in from a code.',
};

/** Why the server holds a record, or wants staff to look. `own` are the dock's words for its reasons. */
export const reasonText = (
  reason: string | undefined | null,
  own: Readonly<Record<string, string>> = {},
): string =>
  (reason ? (own[reason] ?? REASONS[reason]) : undefined) ?? 'Look at it before going on.';
