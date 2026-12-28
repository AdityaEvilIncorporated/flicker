import {
  callServer,
  onServerNews,
  ServerError,
  type DockSwitch,
  type Role,
} from '@flicker/dock-sdk/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Person {
  /** Changes when someone else signs in, which makes the app load everything again. */
  readonly id: string;
  readonly name: string;
  readonly role: Role;
}

export type Session =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'failed'; readonly offline: boolean }
  | { readonly kind: 'ready'; readonly person: Person; readonly switches: readonly DockSwitch[] };

type Who = { kind: 'staff'; staff: { id: string; name: string; role: Role } } | { kind: 'owner' };

async function loadSwitches(background: boolean): Promise<readonly DockSwitch[]> {
  try {
    const answer = await callServer<{ docks: DockSwitch[] }>('/api/docks/switches', { background });
    return answer.docks;
  } catch (error) {
    // A server with no docks mounted has no switches.
    if (error instanceof ServerError && error.code === 'NOT_FOUND') return [];
    throw error;
  }
}

async function load(background: boolean): Promise<Session> {
  try {
    const who = await callServer<Who>('/api/staff-session', { background });
    const person: Person =
      who.kind === 'staff' ? who.staff : { id: 'owner', name: 'Owner', role: 'owner' };
    return { kind: 'ready', person, switches: await loadSwitches(background) };
  } catch (error) {
    if (error instanceof ServerError && error.status === 401) return { kind: 'signed_out' };
    return { kind: 'failed', offline: error instanceof ServerError && error.code === 'OFFLINE' };
  }
}

/**
 * Who is signed in and which docks work. Asked again when a dock refuses a write and when the app
 * comes back to the front. Sign-in screens call `reload` once they have signed someone in.
 */
export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'loading' });

  // Only the newest answer counts, so a slow one cannot bring back the person who has since left.
  const asked = useRef(0);

  const reload = useCallback(async (background = false) => {
    const mine = ++asked.current;
    const next = await load(background);
    if (mine !== asked.current) return;
    // A check nobody asked for must not replace a working screen because the network dropped.
    setSession((last) =>
      background && next.kind === 'failed' && last.kind === 'ready' ? last : next,
    );
  }, []);

  useEffect(() => {
    void reload();
    const check = () => {
      if (document.visibilityState === 'visible') void reload(true);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    const stop = onServerNews((news) => {
      if (news !== 'signed_out') return void reload(true);
      asked.current++;
      setSession({ kind: 'signed_out' });
    });
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
      stop();
    };
  }, [reload]);

  return { session, reload };
}
