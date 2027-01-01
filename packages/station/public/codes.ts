import { randomInt, randomUUID } from 'node:crypto';
import { data, type TenantSession, type Tx } from '@flicker/db';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { recordActivity } from '../activity/record';
import { AppError } from '../src/errors';
import type { Principal } from '../staff/access';
import { endVisits } from './visits';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const CODE_LENGTH = 16;

/** 80 random bits: nobody finds one by trying. */
export const newPublicCode = (): string =>
  Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export interface PlaceCode {
  readonly id: string;
  readonly placeId: string;
  /** What the printed address ends with. */
  readonly code: string;
}

const c = data.publicCodes;
const placeCode = { id: c.id, placeId: c.placeId, code: c.code };

const inUse = (session: TenantSession, placeIds: readonly string[]) =>
  and(eq(c.tenantId, session.tenantId), inArray(c.placeId, [...placeIds]), isNull(c.retiredAt));

/**
 * The code in use at each of these places, made now where there is none, in the order asked. The
 * dock that owns the places must have checked that they exist and are not archived.
 *
 * The restaurant's own id stands for the restaurant as a whole. At an outlet after the first that is
 * the outlet, so that its pages open there and the two never share a code.
 */
export async function codesForPlaces(
  tx: Tx,
  session: TenantSession,
  placeIds: readonly string[],
): Promise<PlaceCode[]> {
  if (placeIds.length === 0) return [];
  let whole = session.tenantId;
  if (placeIds.includes(whole)) {
    const { rows } = await tx.execute<{ id: string }>(sql`SELECT app.outlet_key() AS id`);
    whole = rows[0]?.id ?? whole;
  }
  const wanted = placeIds.map((id) => (id === session.tenantId ? whole : id.toLowerCase()));
  const found = await tx.select(placeCode).from(c).where(inUse(session, wanted));
  const known = new Set(found.map((row) => row.placeId));
  // Sorted, so that two people opening the same sheet do not wait for each other for ever.
  const missing = [...new Set(wanted)].filter((id) => !known.has(id)).sort();
  if (missing.length > 0) {
    await tx
      .insert(c)
      .values(
        missing.map((placeId) => ({
          tenantId: session.tenantId,
          id: randomUUID(),
          placeId,
          code: newPublicCode(),
        })),
      )
      .onConflictDoNothing();
    // Read back, because someone else may have made some of them a moment earlier.
    found.push(...(await tx.select(placeCode).from(c).where(inUse(session, missing))));
  }
  const byPlace = new Map(found.map((row) => [row.placeId, row]));
  return wanted.map((id) => {
    const row = byPlace.get(id);
    if (row === undefined) throw new AppError('CONFLICT');
    return row;
  });
}

/** Every code of this restaurant that works now, for a device that has to know a table by its code. */
export async function codesInUse(
  tx: Tx,
  session: TenantSession,
): Promise<readonly { readonly placeId: string; readonly code: string }[]> {
  return tx
    .select({ placeId: c.placeId, code: c.code })
    .from(c)
    .where(and(eq(c.tenantId, session.tenantId), isNull(c.retiredAt)));
}

/** The place a printed code stands for. Undefined for one that was replaced or is of another restaurant. */
export async function findCode(
  tx: Tx,
  session: TenantSession,
  code: string,
): Promise<{ readonly placeId: string } | undefined> {
  const [row] = await tx
    .select({ placeId: c.placeId })
    .from(c)
    .where(and(eq(c.tenantId, session.tenantId), eq(c.code, code), isNull(c.retiredAt)));
  return row;
}

/** How many places have a code in use. The code of the public menu, on the restaurant or an outlet, is none. */
export async function countCodes(
  tx: Tx,
  { tenantId }: TenantSession,
  /** Places whose code is not for guests. */
  except: readonly string[] = [],
): Promise<number> {
  const o = data.outlets;
  const outlets = tx.select({ id: o.id }).from(o).where(eq(o.tenantId, tenantId));
  const counted = and(notInArray(c.placeId, [tenantId, ...except]), notInArray(c.placeId, outlets));
  return tx.$count(c, and(eq(c.tenantId, tenantId), counted, isNull(c.retiredAt)));
}

/** Stops this code and ends the visits at its place. False if it was not in use any more. */
async function retire(tx: Tx, session: TenantSession, placeId: string, codeId: string) {
  const retired = await tx
    .update(c)
    .set({ retiredAt: new Date() })
    .where(and(inUse(session, [placeId]), eq(c.id, codeId)))
    .returning({ id: c.id });
  if (retired.length === 0) return false;
  await endVisits(tx, session, { placeId });
  return true;
}

/**
 * Gives a place a new code. The old one stops at once, and so do the visits it opened: a code is
 * replaced because it is in the wrong hands. `codeId` is the code to replace, so a second tap or a
 * retry returns the new code and does not make the sheet just printed useless.
 */
export async function replaceCode(
  tx: Tx,
  actor: Principal,
  { placeId, codeId }: { readonly placeId: string; readonly codeId: string },
): Promise<PlaceCode> {
  if (await retire(tx, actor, placeId, codeId)) {
    await recordActivity(tx, actor, { action: 'codes.replaced', recordId: placeId });
    const [made] = await codesForPlaces(tx, actor, [placeId]);
    if (made !== undefined) return made;
  }
  const [current] = await tx
    .select(placeCode)
    .from(c)
    .where(inUse(actor, [placeId]));
  if (current === undefined) throw new AppError('NOT_FOUND');
  return current;
}

/** For a place that is archived. Its code opens nothing from now on. */
export async function retireCode(tx: Tx, actor: Principal, placeId: string): Promise<void> {
  const [current] = await tx
    .select(placeCode)
    .from(c)
    .where(inUse(actor, [placeId]));
  if (current !== undefined && (await retire(tx, actor, placeId, current.id))) {
    await recordActivity(tx, actor, { action: 'codes.retired', recordId: placeId });
  }
}
