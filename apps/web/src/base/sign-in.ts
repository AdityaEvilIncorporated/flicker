import { callServer, ServerError, type CallOptions, type Role } from '@flicker/dock-sdk/ui';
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
  /** A kitchen screen: its board may stay on while the names wait. */
  readonly lockedScreen?: boolean | undefined;
  /** The restaurant of whoever was here last in this tab. */
  readonly place?: string | undefined;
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

/** How long a question about who is here may take before it counts as no answer. */
const ANSWER_MS = 8_000;

export async function timed<T>(path: string, options: CallOptions = {}): Promise<T> {
  try {
    return await callServer<T>(path, {
      ...options,
      signInStep: true,
      signal: AbortSignal.timeout(ANSWER_MS),
    });
  } catch (error) {
    if (error instanceof ServerError) throw error;
    // It took too long: something is there, but it does not answer.
    throw new ServerError('OFFLINE', 504, 'No connection');
  }
}

/** Nothing came back, or not from our server as it should be: go on as without the internet. */
export const isNoAnswer = (error: unknown) =>
  error instanceof ServerError &&
  (error.code === 'OFFLINE' || error.code === 'FAILED' || error.status >= 500);

export async function namesFromServer(): Promise<PinChoices> {
  const answer = await timed<{
    device: { name: string };
    staff: Someone[];
    lockedScreen?: boolean;
  }>('/api/device', { quiet: true });
  flags.setDevice(true);
  return {
    kind: 'pin',
    device: answer.device.name,
    people: answer.staff,
    offline: false,
    lockedScreen: answer.lockedScreen === true,
  };
}

let entering: Promise<void> | undefined;
let entries = 0;
let unready: string | undefined;

/** A PIN is being checked: asking who is here now could undo the answer. */
export const isEntering = () => entering !== undefined;

/**
 * Call it before asking the server who is here. When the answer comes, `overtaken()` says whether
 * someone began to enter a PIN after that: then the answer is about whoever was here before, and
 * must not lock out the new person. Wait for `settled()` and ask again.
 */
export function beforeAsking() {
  const at = entries;
  return {
    overtaken: () => entries !== at || isEntering(),
    settled: async () => entering,
  };
}

/**
 * The server accepted this person in this tab, but the device could not be made ready for working
 * without the internet. They are let in; saving offline asks for the PIN.
 */
export const isUnready = (staffId: string) => unready === staffId;

export interface PinResult {
  /** Why it did not work. Missing: signed in. */
  readonly message?: string;
  /** The device itself was refused: ask the server again what this browser is. */
  readonly recheck?: boolean;
}

export async function enterPin(staffId: string, pin: string): Promise<PinResult> {
  let accepted = false;
  let failure: unknown;
  entries += 1;
  let done: () => void = () => undefined;
  entering = new Promise((resolve) => (done = resolve));
  unready = undefined;
  flags.setActive(Date.now());
  try {
    await offline.signInOffline({ staffId, pin, accepted: () => (accepted = true) });
  } catch (error) {
    failure = error;
  } finally {
    entering = undefined;
    done();
  }
  if (accepted) {
    flags.setUnheard(false);
    if (failure !== undefined) {
      unready = staffId;
      offline.lock();
    }
    return {};
  }
  if (failure === undefined) {
    flags.setUnheard(true);
    return {};
  }
  const { code } = failure as { code?: string };
  return { message: pinMessage(failure), recheck: code === 'NOT_SET_UP' };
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
