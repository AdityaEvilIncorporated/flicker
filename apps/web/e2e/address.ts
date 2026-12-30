import { randomInt } from 'node:crypto';

/**
 * Sign-in codes are counted by network address, and the server reads it from this header, as behind
 * Cloudflare. A new one, from a range kept for tests, for each sign-in: tests run side by side, so
 * a counter in one file would meet the same number of another.
 */
export const ownAddress = () => ({
  'cf-connecting-ip': `198.18.${randomInt(256)}.${randomInt(1, 255)}`,
});
