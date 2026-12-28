import { describe, expect, test } from 'vitest';
import {
  computeTotpStep,
  decodeBase32,
  encodeBase32,
  generateTotpCode,
  matchTotpStep,
} from './totp';

describe('RFC 6238 TOTP helper', () => {
  test('matches the RFC 6238 SHA-1 test vector', () => {
    const key = new TextEncoder().encode('12345678901234567890');
    // RFC 6238 Appendix B: T = 59s, step = 1, 8-digit SHA-1 = 94287082
    expect(computeTotpStep(59_000, 30)).toBe(1n);
    expect(generateTotpCode(key, 1n, 8)).toBe('94287082');
    expect(generateTotpCode(key, 1n, 6)).toBe('287082');
  });

  test('encodes and decodes base32 secrets and matches within window', () => {
    const raw = 'flicker-totp-key';
    // Base32 of "flicker-totp-key" matches RFC 4648 without padding.
    const encoded = 'MZWGSY3LMVZC25DPORYC223FPE';
    expect(encodeBase32(new TextEncoder().encode(raw))).toBe(encoded);
    expect(new TextDecoder().decode(decodeBase32(encoded))).toBe(raw);

    const nowMs = 1_700_000_010_000;
    const step = computeTotpStep(nowMs, 30);
    const current = generateTotpCode(raw, step, 6);
    const previous = generateTotpCode(raw, step - 1n, 6);
    const next = generateTotpCode(raw, step + 1n, 6);
    const stale = generateTotpCode(raw, step - 2n, 6);

    expect(matchTotpStep(raw, current, { nowMs })).toBe(step);
    expect(matchTotpStep(raw, previous, { nowMs })).toBe(step - 1n);
    expect(matchTotpStep(raw, next, { nowMs })).toBe(step + 1n);
    expect(matchTotpStep(raw, stale, { nowMs })).toBeNull();
    expect(matchTotpStep(raw, 'abc123', { nowMs })).toBeNull();
    expect(matchTotpStep(raw, '12345', { nowMs })).toBeNull();
  });
});
