import {
  callServer,
  onServerNews,
  ServerError,
  type DockSwitch,
  type Role,
} from '@flicker/dock-sdk/ui';
import { connectLive } from '@flicker/station/live/client';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Person {
  /** Restaurant and person. When it changes, the app starts again with nothing loaded. */
  readonly id: string;
  readonly name: string;
  readonly role: Role;
  readonly kind: 'staff' | 'owner';
  readonly permissions: readonly string[];
}

export type Session =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'failed'; readonly offline: boolean }
  | { readonly kind: 'ready'; readonly person: Person; readonly switches: readonly DockSwitch[] };

type Who = { restaurantId: string; permissions?: readonly string[] } & (
  { kind: 'staff'; staff: { id: string; name: string; role: Role } } | { kind: 'owner' }
);

async function loadSwitches(background: boolean): Promise<readonly DockSwitch[]> {
  try {
    const answer = await callServer<{ docks: DockSwitch[] }>('/api/docks/switches', {
      background,
      quiet: true,
    });
    return answer.docks;
  } catch (error) {
    // A server with no docks mounted has no switches.
    if (error instanceof ServerError && error.code === 'NOT_FOUND') return [];
    throw error;
  }
}

async function load(background: boolean): Promise<Session> {
  try {
    const who = await callServer<Who>('/api/staff-session', { background, quiet: true });
    const known =
      who.kind === 'staff' ? who.staff : { id: 'owner', name: 'Owner', role: 'owner' as const };
    const person: Person = {
      ...known,
      id: `${who.restaurantId}/${known.id}`,
      kind: who.kind,
      permissions: who.permissions ?? [],
    };
    return { kind: 'ready', person, switches: await loadSwitches(background) };
  } catch (error) {
    if (error instanceof ServerError && error.status === 401) return { kind: 'signed_out' };
    return { kind: 'failed', offline: error instanceof ServerError && error.code === 'OFFLINE' };
  }
}

/** The next person starts at their own place, not on the last one's screen. */
function clearAddress() {
  const { hash, pathname, search } = window.location;
  if (!hash || hash.startsWith('#gallery')) return;
  window.history.replaceState(null, '', pathname + search);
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
  // Only the newest answer counts, so a slow one cannot bring back the person who has since left.
  const asked = useRef(0);
  const lastPerson = useRef<string>(undefined);
  const ready = useRef(false);

  const ask = useCallback(async (background: boolean, keepOnFailure: boolean) => {
    const mine = ++asked.current;
    const next = await load(background);
    if (mine !== asked.current) return;
    // A check nobody asked for must not replace a working screen because the network dropped.
    if (next.kind === 'failed' && keepOnFailure && ready.current) return;
    const person = next.kind === 'ready' ? next.person.id : undefined;
    const someoneElse =
      person !== undefined && lastPerson.current !== undefined && person !== lastPerson.current;
    if (next.kind === 'signed_out' || someoneElse) clearAddress();
    if (person !== undefined) lastPerson.current = person;
    ready.current = next.kind === 'ready';
    setSession(next);
  }, []);

  const reload = useCallback((background = false) => ask(background, background), [ask]);

  /**
   * A refusal may be a late answer to the person before, so the server is asked who is here now.
   * Without an answer the screen is not kept.
   */
  const confirm = useCallback(() => {
    if (ready.current) void ask(true, false);
  }, [ask]);

  useEffect(() => {
    void reload();
    const check = () => {
      if (document.visibilityState === 'visible') void reload(true);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    const stop = onServerNews((news) => (news === 'signed_out' ? confirm() : void reload(true)));
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      stop();
    };
  }, [reload, confirm]);

  // One connection per sign-in, so that a switch changed elsewhere shows at once.
  const person = session.kind === 'ready' ? session.person.id : undefined;
  useEffect(() => {
    if (person === undefined) return;
    const live = connectLive({
      onReload: () => void reload(true),
      onChange: (notices) => {
        if (notices.some((n) => n.kind === 'switches')) void reload(true);
      },
      onSignedOut: confirm,
    });
    window.addEventListener('online', live.retryNow);
    return () => {
      window.removeEventListener('online', live.retryNow);
      live.close();
    };
  }, [person, reload, confirm]);

  return { session, reload };
}
