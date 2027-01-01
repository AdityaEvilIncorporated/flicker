import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { eq } from 'drizzle-orm';
import * as t from '../db/schema';

/**
 * What a phone scans to show that it is in the restaurant: which kind of code, when it was made, the
 * outlet, and a proof that this server made it for this restaurant. Nothing in it is secret.
 */
export const CODE_MS = 30_000;
/** From when a code appears until it is no use: time to open the app and enter a PIN. */
export const CODE_COUNTS_MS = 120_000;
/** A device's clock may be a little behind. */
const EARLY_MS = 30_000;

const KINDS = { code: 1, printed: 2 } as const;
type Kind = keyof typeof KINDS;
const HEAD = 1 + 4 + 16;
const PROOF = 12;

const proofOf = (secret: string, tenantId: string, head: Buffer): Buffer =>
  createHmac('sha256', secret).update(tenantId).update(head).digest().subarray(0, PROOF);

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

export interface CodeKey {
  readonly tenantId: string;
  readonly secret: string;
}

export function makeCode(
  { tenantId, secret }: CodeKey,
  kind: Kind,
  outletId: string,
  at: Date,
): string {
  const head = Buffer.alloc(HEAD);
  head.writeUInt8(KINDS[kind], 0);
  head.writeUInt32BE(
    kind === 'code' ? Math.floor(at.getTime() / CODE_MS) : dayNumber(businessDate(at)),
    1,
  );
  head.write(outletId.replaceAll('-', ''), 5, 'hex');
  return Buffer.concat([head, proofOf(secret, tenantId, head)]).toString('base64url');
}

export type Scanned =
  | { readonly kind: Kind; readonly outletId: string; readonly isFresh: boolean }
  /** Of another restaurant, or made up. */
  | undefined;

export function readCode({ tenantId, secret }: CodeKey, code: string, at: Date): Scanned {
  const bytes = Buffer.from(code, 'base64url');
  if (bytes.length !== HEAD + PROOF) return undefined;
  const head = bytes.subarray(0, HEAD);
  if (!timingSafeEqual(bytes.subarray(HEAD), proofOf(secret, tenantId, head))) return undefined;
  const kind = head.readUInt8(0) === KINDS.code ? 'code' : 'printed';
  const made = head.readUInt32BE(1);
  const age = at.getTime() - made * CODE_MS;
  const isFresh =
    kind === 'code'
      ? age >= -EARLY_MS && age < CODE_COUNTS_MS
      : made === dayNumber(businessDate(at));
  const outletId = head
    .subarray(5)
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return { kind, outletId, isFresh };
}

/** This restaurant's key, made when it is first needed. */
export async function keyOf(tx: Tx, { tenantId }: TenantSession): Promise<CodeKey> {
  const k = t.keys;
  const find = async () =>
    (await tx.select({ secret: k.codeSecret }).from(k).where(eq(k.tenantId, tenantId)))[0];
  let found = await find();
  if (found === undefined) {
    const codeSecret = randomBytes(32).toString('base64url');
    await tx.insert(k).values({ tenantId, id: tenantId, codeSecret }).onConflictDoNothing();
    found = await find();
  }
  if (found === undefined) throw new Error('No key for the codes');
  return { tenantId, secret: found.secret };
}
