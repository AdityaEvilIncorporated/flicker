import {
  createLiveFeed,
  holdCallsWhile,
  keepConnected,
  onServerNews,
  saveOnlyIn,
  ServerError,
  type DockSwitch,
  type Role,
} from '@flicker/dock-sdk/ui';
import { connectLive } from '@flicker/station/live/client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flags } from './base/flags';
import { isHeld, onHoldChange } from './base/hold';
import {
  beforeAsking,
  isCode,
  isEntering,
  isNoAnswer,
  isUnready,
  namesFromServer,
  namesOffline,
  timed,
  type PinChoices,
} from './base/sign-in';
import { offline } from './offline/client';
import { approvedMeanwhile, isPreparing, toRequest } from './setup/preparing';
import type { Signup } from './signup/api';

export interface Person {
  /** Restaurant and person. When it changes, the app starts again with nothing loaded. */
  readonly id: string;
  readonly name: string;
  readonly role: Role;
  /** Missing for an owner signed in by email on their own browser, which never locks. */
  readonly staffId?: string;
  readonly permissions: readonly string[];
  /** A manager who belongs to one outlet, which is that of this device. */
  readonly outletId?: string;
  /** An owner who sets up a restaurant whose request still waits. They stay the same person after. */
  readonly preparing?: true;
}

/** One that an owner on their own browser can look at. */
export interface Outlet {
  readonly id: string;
  readonly name: string;
  /** What it had stays readable. */
  readonly closed: boolean;
}

export type Session =
  | { readonly kind: 'loading' }
  /** Not a shared device: sign in by email. */
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'removed' }
  | PinChoices
  | {
      readonly kind: 'failed';
      readonly why: 'no_internet' | 'no_answer' | 'server_down' | 'refused';
    }
  | {
      readonly kind: 'ready';
      readonly person: Person;
      readonly switches: readonly DockSwitch[];
      /** Only when there are several and nobody's device says which. */
      readonly outlets?: readonly Outlet[];
      /** Our team has turned off ordering from diners' phones. */
      readonly orderingOff: boolean;
      readonly idleMinutes: number;
      /** This device keeps its kitchen board while it is locked. */
      readonly kitchenScreen: boolean;
    };

type Who = { restaurantId: string; permissions?: readonly string[] } & (
  | {
      kind: 'staff';
      staff: { id: string; name: string; role: Role };
      idleLockMinutes: number;
      kitchenScreen?: boolean;
      outletId?: string;
    }
  | { kind: 'owner'; outlets?: readonly Outlet[] }
);

/** Kept on the device, to open the app for a PIN given without the internet. */
interface Saved {
  readonly restaurantId: string;
  readonly switches: readonly DockSwitch[];
  readonly orderingOff?: boolean;
  readonly idleMinutes: number;
  readonly kitchenScreen?: boolean;
}

holdCallsWhile(flags.unheard);

const DEFAULT_IDLE_MINUTES = 5;

async function loadSwitches(
  background: boolean,
): Promise<{ switches: readonly DockSwitch[]; orderingOff: boolean }> {
  try {
    const answer = await timed<{ docks: DockSwitch[]; orderingStoppedAt?: string | null }>(
      '/api/docks/switches',
      { background, quiet: true },
    );
    return { switches: answer.docks, orderingOff: Boolean(answer.orderingStoppedAt) };
  } catch (error) {
    // A server with no docks mounted has no switches.
    if (isCode(error, 'NOT_FOUND')) return { switches: [], orderingOff: false };
    throw error;
  }
}

/** Forgets the restaurant's data on a device that was removed. */
async function removed(): Promise<Session> {
  await offline.deviceRemoved().catch(() => undefined);
  return { kind: 'removed' };
}

/** An answer from something on the way, such as the sign-in page of a Wi-Fi, is no internet either. */
function failed(error: unknown): Session {
  if (!isNoAnswer(error)) return { kind: 'failed', why: 'refused' };
  // Our own time limit ran out: a slow connection as much as a server that does not answer.
  if (isCode(error, 'OFFLINE') && error instanceof ServerError && error.status === 504) {
    return { kind: 'failed', why: 'no_answer' };
  }
  const down = error instanceof ServerError && error.status >= 500;
  return { kind: 'failed', why: down ? 'server_down' : 'no_internet' };
}

async function refusal(error: unknown): Promise<Session> {
  if (isCode(error, 'DEVICE_REMOVED')) return removed();
  if (error instanceof ServerError && error.status === 401) {
    return flags.wasDevice() ? removed() : { kind: 'signed_out' };
  }
  return failed(error);
}

async function withoutInternet(error: unknown): Promise<Session> {
  try {
    const who = await offline.person();
    const saved = who && (await offline.readCopy<Saved>('session'));
    if (who && saved) {
      const {
        restaurantId,
        switches,
        orderingOff = false,
        idleMinutes,
        kitchenScreen = false,
      } = saved;
      // This person's own rights: the saved copy is from whoever was online last.
      const { staffId, name, role, permissions } = who;
      return {
        kind: 'ready',
        person: {
          id: `${restaurantId}/${staffId}`,
          staffId,
          name,
          role: role as Role,
          permissions,
        },
        switches,
        orderingOff,
        idleMinutes,
        kitchenScreen,
      };
    }
  } catch {
    // Fall back to the names.
  }
  return (await namesOffline()) ?? failed(error);
}

/** The sign-in screen of this shared device. */
async function atThePin(): Promise<Session> {
  try {
    return await namesFromServer();
  } catch (error) {
    if (isNoAnswer(error)) return withoutInternet(error);
    if (isCode(error, 'DEVICE_REQUIRED') && !flags.wasDevice()) return { kind: 'signed_out' };
    return refusal(error);
  }
}

/** Opens the restaurant if the request was approved. */
async function openApproved(background: boolean): Promise<boolean> {
  const { restaurant } = await timed<Signup>('/api/signup', { background, quiet: true });
  if (restaurant?.state !== 'approved' || restaurant.status !== 'active') return false;
  await timed('/api/auth/select-tenant', {
    method: 'POST',
    background,
    quiet: true,
    body: { tenantId: restaurant.id },
  });
  return true;
}

/**
 * An owner whose request still waits. Once it was answered, they go back to it. But with a screen
 * open they may be typing, so an approval lets them go on right there.
 */
async function whilePreparing(background: boolean, open: boolean): Promise<Session> {
  try {
    const who = await timed<Who>('/api/staff-session', { background, quiet: true });
    const person: Person = {
      name: 'Set up',
      role: 'owner',
      id: `${who.restaurantId}/owner`,
      permissions: who.permissions ?? [],
      preparing: true,
    };
    const { switches, orderingOff } = await loadSwitches(background);
    return {
      kind: 'ready',
      person,
      switches,
      orderingOff,
      idleMinutes: DEFAULT_IDLE_MINUTES,
      kitchenScreen: false,
    };
  } catch (error) {
    const answered = isCode(error, 'ANSWERED');
    const refused = error instanceof ServerError && [401, 403].includes(error.status);
    // Such as too many requests: that says nothing about the request.
    if (!answered && !refused) return failed(error);
    if (answered && open) {
      try {
        if (await openApproved(background)) {
          approvedMeanwhile();
          return await load(background, open);
        }
      } catch (e) {
        if (!(e instanceof ServerError && [401, 403].includes(e.status))) {
          return failed(e);
        }
      }
    }
    toRequest();
    return { kind: 'loading' };
  }
}

/** `open`: someone's screen is showing. */
async function load(background: boolean, open: boolean): Promise<Session> {
  if (isPreparing()) return whilePreparing(background, open);
  const { overtaken, settled } = beforeAsking();
  const again = async () => {
    await settled();
    return load(background, open);
  };
  if (flags.unheard()) {
    try {
      await timed('/api/staff-session/lock', { method: 'POST', quiet: true, body: {} });
      if (overtaken()) return await again();
      flags.setUnheard(false);
      offline.lock();
      return await atThePin();
    } catch (error) {
      if (isNoAnswer(error)) return withoutInternet(error);
      if (!isCode(error, 'DEVICE_REQUIRED')) return refusal(error);
      flags.setUnheard(false);
    }
  }
  try {
    const who = await timed<Who>('/api/staff-session', { background, quiet: true });
    if (who.kind === 'staff' && !isUnready(who.staff.id)) {
      // Records are saved as whoever this tab's PIN said, so that must be who is shown. After a
      // reload, or a switch in another tab, the PIN is asked for.
      const here = await offline.person().catch(() => undefined);
      if (here?.staffId !== who.staff.id) {
        if (overtaken()) return await again();
        offline.lock();
        return await atThePin();
      }
    }
    const permissions = who.permissions ?? [];
    const person: Person =
      who.kind === 'staff'
        ? {
            ...who.staff,
            staffId: who.staff.id,
            id: `${who.restaurantId}/${who.staff.id}`,
            permissions,
            ...(who.outletId === undefined ? {} : { outletId: who.outletId }),
          }
        : { name: 'Owner', role: 'owner', id: `${who.restaurantId}/owner`, permissions };
    const { switches, orderingOff } = await loadSwitches(background);
    const idleMinutes = who.kind === 'staff' ? who.idleLockMinutes : DEFAULT_IDLE_MINUTES;
    const kitchenScreen = who.kind === 'staff' && who.kitchenScreen === true;
    flags.setDevice(who.kind === 'staff');
    if (who.kind === 'staff') {
      const saved: Saved = {
        restaurantId: who.restaurantId,
        switches,
        orderingOff,
        idleMinutes,
        kitchenScreen,
      };
      void offline.saveCopy('session', saved).catch(() => undefined);
    }
    const outlets = who.kind === 'owner' ? who.outlets : undefined;
    return {
      ...{ kind: 'ready', person, switches, orderingOff, idleMinutes, kitchenScreen },
      ...(outlets === undefined ? {} : { outlets }),
    };
  } catch (error) {
    if (isCode(error, 'PIN_REQUIRED')) {
      if (overtaken()) return again();
      // Or the person the server just turned away would be let back in once the internet drops.
      offline.lock();
      return atThePin();
    }
    if (isNoAnswer(error)) return withoutInternet(error);
    return refusal(error);
  }
}

/** The next person starts at their own place, not on the last one's screen. */
function clearAddress() {
  const { hash, pathname, search } = window.location;
  if (!hash || hash.startsWith('#gallery')) return;
  // The state holds the page's number, by which the arrow finds its way back.
  window.history.replaceState(window.history.state, '', pathname + search);
  // replaceState is silent, and the app draws from the address.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/**
 * Who is signed in and which docks work. Asked again when the server says that either changed, and
 * when the app comes back to the front. Sign-in screens call `reload` once they have signed someone
 * in.
 */
export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'loading' });
  const [liveFeed] = useState(() => createLiveFeed());
  // Only the newest answer counts, so a slow one cannot bring back the person who has since left.
  const asked = useRef(0);
  const lastPerson = useRef<string>(undefined);
  const ready = useRef(false);
  const asking = useRef(0);
  const lastStaff = useRef<string>(undefined);
  const lastNames = useRef<PinChoices>(undefined);
  /** The mark, as known when this device locks. */
  const marked = useRef(false);
  const boardShown = useRef(false);

  const showNames = useCallback((names: PinChoices) => {
    boardShown.current = names.lockedScreen === true;
    const place = lastPerson.current?.split('/')[0];
    setSession({ ...names, lastId: lastStaff.current, place });
  }, []);

  const ask = useCallback(
    async (background: boolean, keepOnFailure: boolean) => {
      // Whoever holds the screen has the server asked again on letting go.
      if (isEntering() || isHeld()) return;
      const mine = ++asked.current;
      asking.current += 1;
      const preparing = isPreparing();
      const next = await load(background, ready.current).finally(() => (asking.current -= 1));
      if (mine !== asked.current || isHeld()) return;
      // A check nobody asked for must not replace a working screen because the network dropped.
      const dropped = next.kind === 'failed' || (next.kind === 'pin' && next.offline);
      // Nor may any check take a half-filled form from an owner who sets up.
      const keep = keepOnFailure || preparing;
      if (dropped && ((keep && ready.current) || boardShown.current)) return;
      const person = next.kind === 'ready' ? next.person.id : undefined;
      const someoneElse =
        person !== undefined && lastPerson.current !== undefined && person !== lastPerson.current;
      if (next.kind === 'signed_out' || next.kind === 'pin' || someoneElse) clearAddress();
      if (person !== undefined) lastPerson.current = person;
      if (next.kind === 'ready') {
        lastStaff.current = next.person.staffId;
        marked.current = next.kitchenScreen;
      }
      ready.current = next.kind === 'ready';
      if (next.kind === 'pin') {
        lastNames.current = next;
        return showNames(next);
      }
      boardShown.current = false;
      setSession(next);
    },
    [showNames],
  );

  const reload = useCallback((background = false) => ask(background, background), [ask]);

  /** Hides everything at once, then tells the device and the server. */
  const lock = useCallback(() => {
    flags.setUnheard(true);
    offline.lock();
    asked.current += 1;
    ready.current = false;
    clearAddress();
    const names =
      lastNames.current ??
      (marked.current
        ? ({ kind: 'pin', device: undefined, people: [], offline: false } as const)
        : undefined);
    if (names) showNames({ ...names, lockedScreen: marked.current });
    else setSession({ kind: 'loading' });
    void ask(true, false);
  }, [ask, showNames]);

  /**
   * A refusal may be a late answer to the person before, so the server is asked who is here now.
   * If the network drops right then, `withoutInternet()` still keeps an offline session on a set-up
   * device; otherwise the app shows the offline names or a failure screen.
   */
  const confirm = useCallback(() => {
    if (ready.current || boardShown.current) void ask(true, false);
  }, [ask]);

  useEffect(() => {
    void reload();
    const check = () => {
      if (document.visibilityState === 'visible') void reload(true);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    const stop = onServerNews((news) => (news === 'signed_out' ? confirm() : void reload(true)));
    // The server is back and still has the person before: say at once that they have left. Until it
    // knows, everything is saved on the device only.
    const stopAnswers = offline.onAnswer(() => {
      if (flags.unheard() && asking.current === 0) void reload(true);
    });
    return () => {
      stopAnswers();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      stop();
    };
  }, [reload, confirm]);

  // What came in meanwhile was left out, and the connection may have ended with the old sign-in.
  const [line, setLine] = useState(0);
  useEffect(
    () =>
      onHoldChange(() => {
        if (isHeld()) return;
        setLine((n) => n + 1);
        void reload(true);
      }),
    [reload],
  );

  // Set together with the screens, so that none of them ever saves in the name of the one before.
  const restaurant = session.kind === 'ready' ? session.person.id.split('/')[0] : undefined;
  useLayoutEffect(() => {
    saveOnlyIn(restaurant);
    return () => saveOnlyIn(undefined);
  }, [restaurant]);

  // One connection per sign-in, shared by the shell and every open dock screen.
  // There are no messages for a restaurant that is not open yet.
  const person =
    session.kind === 'ready' && !session.person.preparing ? session.person.id : undefined;
  useEffect(() => {
    if (person === undefined) return;
    const live = connectLive({
      onReload: () => {
        void reload(true);
        liveFeed.emitReload();
      },
      onChange: (notices) => {
        // An outlet was added, renamed or closed: the list to choose from is another.
        if (notices.some((n) => n.kind === 'switches' || n.dockId === 'outlets')) {
          void reload(true);
        }
        liveFeed.emitChange(notices);
      },
      onSignedOut: confirm,
    });
    const release = keepConnected(live);
    return () => {
      release();
      live.close();
    };
  }, [person, line, reload, confirm, liveFeed]);

  return { session, reload, lock, liveFeed };
}
