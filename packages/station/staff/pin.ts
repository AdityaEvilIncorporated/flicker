import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../src/errors';

const N = 16384;
const KEY_LENGTH = 32;

export const pinSchema = z.string().regex(/^\d{4}$/);

/**
 * Four digits are quickly tried against a stolen database, so the PIN is mixed with a key that
 * only the server has, and with its owner's id, before the slow hash.
 */
function derive(key: Buffer, staffId: string, pin: string, salt: Buffer): Promise<Buffer> {
  const keyed = createHmac('sha256', key).update(`${staffId.toLowerCase()}:${pin}`).digest();
  return new Promise((resolve, reject) =>
    scrypt(keyed, salt, KEY_LENGTH, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, out) =>
      err ? reject(err) : resolve(out),
    ),
  );
}

/** Stored as `v1$<salt>$<hash>`. */
export async function hashPin(key: Buffer, staffId: string, pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(key, staffId, pin, salt);
  return `v1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPin(
  key: Buffer,
  staffId: string,
  pin: string,
  stored: string,
): Promise<boolean> {
  const [version, salt, hash] = stored.split('$');
  if (version !== 'v1' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await derive(key, staffId, pin, Buffer.from(salt, 'base64url'));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Refuses the PINs people guess first: one digit repeated, and runs such as 1234 or 9876. */
export function assertPinNotEasy(pin: string): void {
  const steps = new Set([...pin].slice(1).map((digit, i) => Number(digit) - Number(pin[i])));
  const [step] = steps;
  if (steps.size === 1 && step !== undefined && Math.abs(step) <= 1) {
    throw new AppError('PIN_TOO_EASY');
  }
}
