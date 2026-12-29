import { createHmac, hkdfSync } from 'node:crypto';
import { recordId } from '@flicker/schemas';
import { z } from 'zod';
import { sameHash } from '../../devices/credentials';
import { OFFLINE_DAYS, PASS_VERSION, PROOF_VERSION, proofText, type SyncRecord } from '../wire';

const claims = z.strictObject({
  tenantId: recordId,
  deviceId: recordId,
  staffId: recordId,
  pinMark: z.string(),
  issuedAt: z.int(),
  expiresAt: z.int(),
  /** Good only for approving this one action on this one record, and never for making records. */
  approves: z.strictObject({ action: z.string(), recordId }).optional(),
});
export type PassClaims = z.infer<typeof claims>;

const derive = (secret: string, salt: string, use: string) =>
  Buffer.from(hkdfSync('sha256', secret, salt, `flicker/${use}/v1`, 32));

/** The key that opens a restaurant's records on its devices. */
export const storeKey = (secret: string, tenantId: string) =>
  derive(secret, tenantId.toLowerCase(), 'offline-store');

/**
 * A pass says: this person's PIN was right on this device. The device adds it to each record, so
 * that a record made without the internet still shows who made it.
 */
export function createPasses(secret: string) {
  const key = derive(secret, '', 'offline-pass');
  const sign = (text: string) => createHmac('sha256', key).update(text).digest('base64url');

  const split = (pass: string) => {
    const [version = '', body = '', end = '', ...more] = pass.split('.');
    return more.length === 0 ? { version, body, end } : { version: '', body: '', end: '' };
  };
  const parse = (body: string) =>
    claims.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));

  return {
    pinMark: (staffId: string, pinHash: string) =>
      sign(`pin:${staffId.toLowerCase()}:${pinHash}`).slice(0, 16),

    issue(
      who: Omit<PassClaims, 'issuedAt' | 'expiresAt'>,
      nowMs: number,
      minutes = OFFLINE_DAYS * 24 * 60,
    ) {
      const expiresAt = nowMs + minutes * 60_000;
      const body = Buffer.from(JSON.stringify({ ...who, issuedAt: nowMs, expiresAt }));
      const text = `${PASS_VERSION}.${body.toString('base64url')}`;
      return { pass: `${text}.${sign(text)}`, expiresAt };
    },

    /** Undefined unless this server made it. Does not look at the time. */
    read(pass: string): PassClaims | undefined {
      const { version, body, end } = split(pass);
      if (version !== PASS_VERSION || !sameHash(end, sign(`${version}.${body}`))) return undefined;
      return parse(body);
    },

    /** For the pass of who made a record: also good is a proof for exactly this record. */
    readFor(record: SyncRecord): PassClaims | undefined {
      const { version, body, end } = split(record.pass);
      if (version !== PROOF_VERSION) return this.read(record.pass);
      const signature = sign(`${PASS_VERSION}.${body}`);
      const proof = createHmac('sha256', signature).update(proofText(record)).digest('base64url');
      return sameHash(end, proof) ? parse(body) : undefined;
    },
  };
}
export type Passes = ReturnType<typeof createPasses>;
