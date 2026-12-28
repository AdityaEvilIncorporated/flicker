import { callServer, ServerError, type Role } from '@flicker/dock-sdk/ui';
import { offline } from '../offline/client';
import { flags } from './flags';

export interface Someone {
  readonly id: string;
  readonly name: string;
  readonly role: Role;
}

/** The names a shared device offers before anyone has entered a PIN. */
export interface PinChoices {
  readonly kind: 'pin';
  readonly device: string | undefined;
  readonly people: readonly Someone[];
  /** The server does not answer, so only people this device knows are listed. */
  readonly offline: boolean;
  /** Who locked it, so they can unlock with one tap. */
  readonly lastId?: string | undefined;
}

export async function namesOffline(): Promise<PinChoices | undefined> {
  try {
    const known = await offline.people();
    if (known.length === 0) return undefined;
    const people = known.map((p) => ({ id: p.staffId, name: p.name, role: p.role as Role }));
    return { kind: 'pin', device: undefined, people, offline: true };
  } catch {
    // Never set up for working without the internet.
    return undefined;
  }
}

export async function namesFromServer(): Promise<PinChoices> {
  const answer = await callServer<{ device: { name: string }; staff: Someone[] }>('/api/device', {
    quiet: true,
  });
  flags.setDevice(true);
  return { kind: 'pin', device: answer.device.name, people: answer.staff, offline: false };
}

/** A message a person can act on, or undefined when they are signed in. */
export async function enterPin(staffId: string, pin: string): Promise<string | undefined> {
  // Set before asking, because the app asks who is here as soon as the server says yes.
  const wasLocked = flags.locked();
  const wasOfflineAs = flags.offlineAs();
  flags.setLocked(false);
  flags.setOfflineAs(undefined);
  flags.setActive(Date.now());
  let failure: unknown;
  try {
    await offline.signInOffline({ staffId, pin });
  } catch (error) {
    failure = error;
  }
  const server = await askWhoIsSignedIn();
  // The server may have said yes and only the preparing for offline failed.
  const code = (failure as { code?: string } | undefined)?.code ?? '';
  const refused = ['PIN_INCORRECT', 'PIN_LOCKED', 'PIN_NEEDS_INTERNET', 'NOT_ALLOWED'];
  if (failure === undefined || (!refused.includes(code) && server === staffId)) {
    if (server !== staffId) flags.setOfflineAs(staffId);
    return undefined;
  }
  flags.setLocked(wasLocked);
  flags.setOfflineAs(wasOfflineAs);
  return pinMessage(failure);
}

async function askWhoIsSignedIn(): Promise<string | undefined> {
  try {
    const who = await callServer<{ staff?: { id: string } }>('/api/staff-session', {
      quiet: true,
    });
    return who.staff?.id;
  } catch {
    return undefined;
  }
}

function pinMessage(error: unknown): string {
  const { code, retryAfterSeconds } = error as { code?: string; retryAfterSeconds?: number };
  switch (code) {
    case 'PIN_INCORRECT':
      return 'Wrong PIN. Try again.';
    case 'PIN_LOCKED': {
      const minutes = Math.max(1, Math.ceil((retryAfterSeconds ?? 300) / 60));
      return `Too many wrong PINs. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
    }
    case 'PIN_NEEDS_INTERNET':
      return 'Too many wrong PINs. Connect to the internet to sign in.';
    case 'NOT_KNOWN_HERE':
    case 'NOT_SET_UP':
      return 'No connection. Without it, only people who signed in here in the last 14 days can.';
    default:
      return 'Could not sign in. Try again.';
  }
}

export const isCode = (error: unknown, code: string) =>
  error instanceof ServerError && error.code === code;
