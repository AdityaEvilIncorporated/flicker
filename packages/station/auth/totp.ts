import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_PERIOD_SECONDS = 30;
const DEFAULT_DIGITS = 6;
const DEFAULT_WINDOW = 1;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_CODE_RE = /^\d{6,8}$/;
const BASE32_PREFIX = 'base32:';

/** Decodes an unpadded (or padded) RFC 4648 base32 string into raw bytes. */
export function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charAt(i);
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid base32 character');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/** Encodes raw bytes as unpadded RFC 4648 base32 for otpauth:// URIs. */
export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET.charAt((value >>> bits) & 0x1f);
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET.charAt((value << (5 - bits)) & 0x1f);
  }
  return out;
}

/** Matches Better Auth's convention: `base32:<secret>` decodes as base32, otherwise UTF-8 bytes. */
export function totpSecretToBytes(secret: string): Uint8Array {
  if (secret.startsWith(BASE32_PREFIX)) {
    return decodeBase32(secret.slice(BASE32_PREFIX.length));
  }
  return new TextEncoder().encode(secret);
}

/** Extracts the RFC 6238 counter step for a Unix timestamp in milliseconds. */
export function computeTotpStep(
  nowMs: number = Date.now(),
  periodSeconds: number = DEFAULT_PERIOD_SECONDS,
): bigint {
  return BigInt(Math.floor(nowMs / (periodSeconds * 1000)));
}

/** Generates an RFC 4226 / RFC 6238 HMAC-SHA1 code for the given step counter. */
export function generateTotpCode(
  secret: string | Uint8Array,
  step: bigint,
  digits: number = DEFAULT_DIGITS,
): string {
  const key = typeof secret === 'string' ? totpSecretToBytes(secret) : secret;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(step, 0);
  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const b0 = (digest[offset] ?? 0) & 0x7f;
  const b1 = (digest[offset + 1] ?? 0) & 0xff;
  const b2 = (digest[offset + 2] ?? 0) & 0xff;
  const b3 = (digest[offset + 3] ?? 0) & 0xff;
  const binary = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
  const modulo = 10 ** digits;
  return String(binary % modulo).padStart(digits, '0');
}

export interface VerifyTotpStepOptions {
  readonly nowMs?: number;
  readonly periodSeconds?: number;
  readonly digits?: number;
  readonly window?: number;
}

/**
 * Verifies a TOTP code in constant time across `[currentStep - window, currentStep + window]`
 * and returns the matched time step (for replay prevention via `last_used_step`), or `null`.
 */
export function matchTotpStep(
  secret: string | Uint8Array,
  code: string,
  options: VerifyTotpStepOptions = {},
): bigint | null {
  const digits = options.digits ?? DEFAULT_DIGITS;
  const periodSeconds = options.periodSeconds ?? DEFAULT_PERIOD_SECONDS;
  const window = options.window ?? DEFAULT_WINDOW;
  const nowMs = options.nowMs ?? Date.now();

  if (!TOTP_CODE_RE.test(code) || code.length !== digits) return null;

  const key = typeof secret === 'string' ? totpSecretToBytes(secret) : secret;
  const currentStep = computeTotpStep(nowMs, periodSeconds);
  const providedBuf = Buffer.from(code, 'utf8');

  let matchedStep: bigint | null = null;
  for (let offset = -window; offset <= window; offset++) {
    const candidateStep = currentStep + BigInt(offset);
    if (candidateStep < 0n) continue;
    const expected = generateTotpCode(key, candidateStep, digits);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (timingSafeEqual(providedBuf, expectedBuf) && matchedStep === null) {
      matchedStep = candidateStep;
    }
  }
  return matchedStep;
}
