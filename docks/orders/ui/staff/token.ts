import {
  callServer,
  isNoAnswer,
  ServerError,
  useDevice,
  type DockDevice,
} from '@flicker/dock-sdk/ui';
import { businessDate } from '@flicker/money';
import type { OfflineOrder } from '../../offline-bodies';
import { ORDERS_PATH } from './model';

export interface TokenNumber {
  day: string;
  letter: string;
  number: number;
}

/** What this device gave out last. It counts by itself, so two orders never get one token. */
interface Given {
  day: string;
  letter: string;
  last: number;
}
const NEW: Given = { day: '', letter: '', last: 0 };

/** The server's view of this device, or null for an owner's own browser, which has no letter. */
export async function askToken(): Promise<TokenNumber | null> {
  try {
    const { day, letter, next } = await callServer<{ day: string; letter: string; next: number }>(
      `${ORDERS_PATH}/tokens/mine`,
      // Quiet: "this is not a shared device" must not sign the person out.
      { method: 'POST', body: {}, quiet: true, timeoutMs: 8_000 },
    );
    return { day, letter, number: next };
  } catch (error) {
    if (error instanceof ServerError && error.code === 'DEVICE_REQUIRED') return null;
    throw error;
  }
}

/** Keeps the letter that this device was just given, with the next number the server knows. */
export const keepLetter = (device: DockDevice, { day, letter, number }: TokenNumber) =>
  device.change<Given>('token', (now = NEW) =>
    now.day === day && now.letter === letter
      ? { ...now, last: Math.max(now.last, number - 1) }
      : { day, letter, last: number - 1 },
  );

const known = (device: DockDevice) => device.change<Given>('token', (now = NEW) => now);

/** Before it is needed: without a letter no order can be taken offline. */
export async function readyLetter(device: DockDevice): Promise<void> {
  if ((await known(device)).letter !== '' || !device.online()) return;
  const mine = await askToken();
  if (mine) await keepLetter(device, mine);
}

export const dayOn = async (device: DockDevice) => businessDate(new Date(await device.time()));

/**
 * The next token of this device, which nobody else gets, with internet or without. The server is
 * asked once a day: only it knows what this device gave out before its browser was cleared.
 */
export async function nextToken(device: DockDevice, atLeast = 1): Promise<TokenNumber> {
  try {
    return await countOn(device, atLeast);
  } catch (error) {
    const full = (error as { code?: string }).code === 'STORAGE_FULL';
    if (!full || !device.online()) throw error;
    return (await withoutWriting(device, atLeast)) ?? Promise.reject(error);
  }
}

/** This device's own numbers of orders that may not be on the server yet. */
const usedOn = async (device: DockDevice, day: string, letter: string) =>
  (await device.records()).flatMap(({ kind, body }) => {
    const token = kind === 'orders.order.add' ? (body as Partial<OfflineOrder>).token : undefined;
    return token?.day === day && token.letter === letter ? [token.number] : [];
  });

/**
 * A full device cannot count, but with internet an order need not be saved on it. The server refuses
 * a number that another tab took meanwhile.
 */
async function withoutWriting(
  device: DockDevice,
  atLeast: number,
): Promise<TokenNumber | undefined> {
  const mine = await askToken().catch((error: unknown) => {
    if (isNoAnswer(error)) return null;
    throw error;
  });
  if (!mine) return undefined;
  const { day, letter } = mine;
  let given = NEW;
  await device.change<Given>('token', (now = NEW) => (given = now)).catch(() => undefined);
  const last = given.day === day && given.letter === letter ? given.last : 0;
  const used = await usedOn(device, day, letter);
  return {
    day,
    letter,
    number: Math.max(mine.number, atLeast, ...[last, ...used].map((n) => n + 1)),
  };
}

async function countOn(device: DockDevice, atLeast: number): Promise<TokenNumber> {
  const day = await dayOn(device);
  let given = await known(device);
  if ((given.letter === '' || given.day !== day) && device.online()) {
    try {
      const mine = await askToken();
      if (mine) given = await keepLetter(device, mine);
    } catch (error) {
      if (!isNoAnswer(error)) throw error;
    }
  }
  const { letter } = given;
  if (letter === '') {
    throw new ServerError(
      'NO_LETTER',
      409,
      'This device has no token letter yet. Connect to the internet once, then it can take orders without it.',
    );
  }
  // An order taken in by QR or made before a copy was put back.
  const used = await usedOn(device, day, letter);
  const { last } = await device.change<Given>('token', (now = NEW) => {
    const before = now.day === day && now.letter === letter ? now.last : 0;
    return { day, letter, last: Math.max(before, atLeast - 1, ...used) + 1 };
  });
  return { day, letter, number: last };
}

/** For a held order that is sent now. Null: the server gives it one. */
export function useToken(): () => Promise<TokenNumber | null> {
  const device = useDevice();
  return () => (device ? nextToken(device) : askToken());
}
