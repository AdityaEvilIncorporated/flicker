import { control, type Database, type TenantSession, type Tx } from '@flicker/db';
import { NAMED, typed } from '@flicker/schemas';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import type { Principal } from '../staff/access';
import { cleanNumber, isFssai, looksLikeGstin, type LegalDetails } from './check';

const { tenantLegal } = control;

/** May be left empty. */
const number = (isRight: (cleaned: string) => boolean) =>
  z
    .string()
    .max(40)
    .nullable()
    .transform((typed) => cleanNumber(typed ?? '') || null)
    .refine((cleaned) => cleaned === null || isRight(cleaned));

/** What the owner or our team sends. Only the length of the numbers is checked. */
export const legalBody = z.strictObject({
  legalName: typed(200, NAMED),
  // One line, as a bill prints it.
  address: typed(400, NAMED, true)
    .transform((text) => text.replace(/[\s,]*[\r\n]+[\s,]*/g, ', ').replace(/\t/g, ' '))
    .refine((text) => text.length <= 400),
  gstin: number(looksLikeGstin),
  fssai: number(isFssai),
});

const FIELDS = ['legalName', 'address', 'gstin', 'fssai'] as const;

/** Which details differ from what is saved, as codes for the activity log. */
export const changedFields = (was: LegalDetails | null, next: LegalDetails): string[] =>
  FIELDS.filter((f) => was === null || was[f] !== next[f]).map((f) =>
    f === 'legalName' ? 'name' : f,
  );

/** The row that counts now, or undefined if nobody has given any details. */
export async function newestLegalRow(
  tx: Tx,
  tenantId: string,
): Promise<{ readonly id: string; readonly details: LegalDetails } | undefined> {
  const [found] = await tx
    .select({
      id: tenantLegal.id,
      details: {
        legalName: tenantLegal.legalName,
        address: tenantLegal.address,
        gstin: tenantLegal.gstin,
        fssai: tenantLegal.fssai,
      },
    })
    .from(tenantLegal)
    .where(eq(tenantLegal.tenantId, tenantId))
    .orderBy(desc(tenantLegal.createdAt), desc(tenantLegal.id))
    .limit(1);
  return found;
}

/** The details that count now, or null if nobody has given any. */
export const newestLegal = async (tx: Tx, tenantId: string): Promise<LegalDetails | null> =>
  (await newestLegalRow(tx, tenantId))?.details ?? null;

/**
 * The one place to read them, for whatever must say whose food it is, such as a bill. The owner
 * decided on 29 December 2026 that diners' pages do not show them, so nothing public sends them.
 */
export const readLegalDetails = (
  controlDb: Database,
  session: TenantSession,
): Promise<LegalDetails | null> =>
  controlDb.withTenant(session, (tx) => newestLegal(tx, session.tenantId));

/**
 * Saves new details under the id of the request. Returns what changed: nothing if they are the same,
 * or if this request was saved before, so that a late repeat cannot bring old details back.
 */
export async function saveLegal(
  tx: Tx,
  tenantId: string,
  id: string,
  details: LegalDetails,
): Promise<string[]> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legal:${tenantId}`}, 0))`);
  const [before] = await tx
    .select({ id: tenantLegal.id })
    .from(tenantLegal)
    .where(and(eq(tenantLegal.tenantId, tenantId), eq(tenantLegal.id, id)));
  if (before !== undefined) return [];
  const changed = changedFields(await newestLegal(tx, tenantId), details);
  if (changed.length > 0) await tx.insert(tenantLegal).values({ tenantId, id, ...details });
  return changed;
}

/**
 * The activity log is in the other database, so one transaction cannot hold both (L-067). As with
 * switching a feature, `asked` is logged before the change and `changed` after it. Only which
 * details changed is logged, never what they say.
 */
export const logLegal = (
  tx: Tx,
  actor: Principal,
  what: 'change_asked' | 'changed',
  id: string,
  fields: string[],
): Promise<void> =>
  recordActivity(tx, actor, { action: `legal.${what}`, recordId: id, details: { fields } });
