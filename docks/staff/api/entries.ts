import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { readSettings } from '@flicker/station/settings';
import { and, asc, desc, eq, gt, gte, isNull, lte, ne, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { staffManifest } from '../manifest';
import type { CheckBody } from '../offline-bodies';
import { LONGEST_ENTRY_MS, LONGEST_STAY_MS } from '../rules';
import { keyOf, readCode } from './codes';
import { atAllOutlets, findDevice, lockStaff, mustKnow, refuse, type Act } from './store';

export type Entry = typeof t.entries.$inferSelect;
type Change = typeof t.changes.$inferSelect;
export interface Done {
  readonly entry: Entry;
  /** The same change came again. */
  readonly repeat: boolean;
}

/** How far back a manager may still write something down. */
const OLDEST_MS = 400 * 86_400_000;
const e = t.entries;
const c = t.changes;

export async function findEntry(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<Entry | undefined> {
  const [found] = await tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, tenantId), eq(e.id, id)));
  return found;
}

export const changesOf = (tx: Tx, { tenantId }: TenantSession, entryId: string) =>
  tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, tenantId), eq(c.entryId, entryId)))
    .orderBy(asc(c.createdAt), asc(c.id));

/** The stay this person is in the middle of at that moment. A much older one was forgotten. */
export async function currentEntry(
  tx: Tx,
  { tenantId }: TenantSession,
  staffId: string,
  at: Date,
): Promise<Entry | undefined> {
  const [found] = await tx
    .select()
    .from(e)
    .where(
      and(
        ...[eq(e.tenantId, tenantId), eq(e.staffId, staffId), isNull(e.outAt), isNull(e.removedAt)],
        ...[lte(e.inAt, at), gt(e.inAt, new Date(at.getTime() - LONGEST_STAY_MS))],
      ),
    )
    .orderBy(desc(e.inAt))
    .limit(1);
  return found;
}

/** Another stay of this person that shares time with this one. One without an end is a moment. */
async function clashes(
  act: Act,
  staffId: string,
  span: { readonly inAt: Date; readonly outAt: Date | null },
  except?: string,
): Promise<boolean> {
  const { tx, session } = act;
  const [inAt, outAt] = [span.inAt.toISOString(), (span.outAt ?? span.inAt).toISOString()];
  const [found] = await atAllOutlets(act, async () =>
    tx
      .select({ id: e.id })
      .from(e)
      .where(
        and(
          ...[eq(e.tenantId, session.tenantId), eq(e.staffId, staffId), isNull(e.removedAt)],
          except === undefined ? undefined : ne(e.id, except),
          sql`(${e.inAt} = ${inAt}::timestamptz OR (
          ${e.inAt} < ${outAt}::timestamptz AND coalesce(${e.outAt}, ${e.inAt}) > ${inAt}::timestamptz)
          OR (${span.outAt === null} AND ${e.inAt} <= ${inAt}::timestamptz
            AND ${e.outAt} > ${inAt}::timestamptz))`,
        ),
      )
      .limit(1),
  );
  return found !== undefined;
}

/** What was done under this id before, if it was the same. Another thing under it is refused. */
async function repeated(act: Act, isSame: (change: Change) => boolean): Promise<Done | undefined> {
  const [change] = await act.tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, act.session.tenantId), eq(c.id, act.changeId)));
  if (change === undefined) return undefined;
  const entry = await findEntry(act.tx, act.session, change.entryId);
  if (entry === undefined || !isSame(change)) refuse('id_used');
  return { entry, repeat: true };
}

/** Saves the entry as it is from now on, and what was done to it beside it. */
async function write(
  act: Act,
  entry: Entry,
  change: Pick<Change, 'kind'> & Partial<Pick<Change, 'how' | 'reason' | 'id'>>,
  isNew: boolean,
): Promise<Entry> {
  const { tx, session, staffId, deviceId, at, changeId, offline } = act;
  const { tenantId } = session;
  const { day, inAt, outAt, removedAt } = entry;
  const saved = isNew
    ? await tx.insert(e).values(entry).returning()
    : await tx
        .update(e)
        .set({ day, inAt, outAt, removedAt })
        .where(and(eq(e.tenantId, tenantId), eq(e.id, entry.id)))
        .returning();
  await tx.insert(c).values({
    ...{ tenantId, id: changeId, entryId: entry.id, inAt, outAt, at },
    outletId: entry.outletId,
    ...{ byStaffId: staffId, deviceId, madeOffline: offline },
    ...change,
  });
  if (saved[0] === undefined) throw new Error('The entry was not saved');
  return saved[0];
}

const begun = (act: Act, id: string, staffId: string, outletId: string | null, inAt: Date) => ({
  ...{ tenantId: act.session.tenantId, id, staffId, outletId, inAt, day: businessDate(inAt) },
  ...{ outAt: null, removedAt: null, createdAt: new Date() },
});

export async function isPoint(
  tx: Tx,
  { tenantId }: TenantSession,
  deviceId: string,
): Promise<boolean> {
  const p = t.points;
  const [found] = await tx
    .select({ isOn: p.isOn })
    .from(p)
    .where(and(eq(p.tenantId, tenantId), eq(p.id, deviceId)));
  return found?.isOn === true;
}

/** What shows that this person is in the restaurant: a code they scanned, or the device they are at. */
async function proveHere(
  { tx, session, deviceId, at }: Act,
  code: string | null,
): Promise<{ how: t.How; outletId: string | null }> {
  if (code === null) {
    if (deviceId === null || !(await isPoint(tx, session, deviceId))) refuse('scan_needed');
    const device = await findDevice(tx, session, deviceId);
    return { how: 'counter', outletId: device?.outletId ?? null };
  }
  const scanned = readCode(await keyOf(tx, session), code, at);
  if (scanned === undefined) refuse('code_unknown');
  if (scanned.kind === 'printed' && !(await readSettings(tx, session, staffManifest)).printedCode) {
    refuse('printed_off');
  }
  if (!scanned.isFresh) refuse('code_old');
  return { how: scanned.kind, outletId: scanned.outletId };
}

/** Somebody checks in or out themselves. */
export async function check(given: Act, body: CheckBody): Promise<Done> {
  // Somebody may check out at another outlet than where they came in, or scan the code of another.
  const act = { ...given, session: { tenantId: given.session.tenantId } };
  return atAllOutlets(given, () => checkAnywhere(act, body));
}

async function checkAnywhere(act: Act, { action, code }: CheckBody): Promise<Done> {
  const { tx, session, staffId, at, changeId } = act;
  if (staffId === null) refuse('no_person');
  await lockStaff(act);
  const before = await repeated(act, (one) => one.kind === action && one.byStaffId === staffId);
  if (before) return before;
  const { how, outletId } = await proveHere(act, code);
  const current = await currentEntry(tx, session, staffId, at);
  if (action === 'in') {
    if (!act.mayBegin) refuse('read_only');
    if (current) refuse('already_in', { since: current.inAt.toISOString() });
    if (await clashes(act, staffId, { inAt: at, outAt: null })) refuse('overlaps');
    const entry = begun(act, changeId, staffId, outletId, at);
    return { entry: await write(act, entry, { kind: 'in', how }, true), repeat: false };
  }
  if (current === undefined || current.inAt >= at) refuse('not_in');
  const entry = { ...current, outAt: at };
  if (await clashes(act, staffId, entry, entry.id)) refuse('overlaps');
  return { entry: await write(act, entry, { kind: 'out', how }, false), repeat: false };
}

export interface Span {
  readonly inAt: Date;
  readonly outAt: Date | null;
}

/** Refuses times that cannot be. */
function checkSpan({ at }: Act, { inAt, outAt }: Span): void {
  if (inAt > at || (outAt !== null && outAt > at)) refuse('in_future');
  if (at.getTime() - inAt.getTime() > OLDEST_MS) refuse('too_old');
  if (outAt === null) {
    if (at.getTime() - inAt.getTime() >= LONGEST_STAY_MS) refuse('needs_out');
  } else if (outAt <= inAt) refuse('out_before_in');
  else if (outAt.getTime() - inAt.getTime() > LONGEST_ENTRY_MS) refuse('too_long');
}
const same = (a: Span, b: Span) =>
  a.inAt.getTime() === b.inAt.getTime() && a.outAt?.getTime() === b.outAt?.getTime();

const inLog = (act: Act, action: 'added' | 'fixed' | 'removed', { id, staffId, day }: Entry) =>
  act.log({ action: `attendance.${action}`, recordId: id, details: { staffId, day } });

export async function addEntry(
  act: Act,
  input: Span & { readonly staffId: string; readonly reason: string },
): Promise<Done> {
  const { staffId, inAt, outAt, reason } = input;
  await lockStaff(act);
  const before = await repeated(act, (one) => one.kind === 'added' && same(one, input));
  if (before) return before;
  await mustKnow(act, [staffId]);
  checkSpan(act, input);
  if (await clashes(act, staffId, input)) refuse('overlaps');
  const fresh = begun(act, act.changeId, staffId, act.session.outletId ?? null, inAt);
  const entry = await write(act, { ...fresh, outAt }, { kind: 'added', reason }, true);
  await inLog(act, 'added', entry);
  return { entry, repeat: false };
}

/** `seen`: what the manager had on the screen, so that two corrections do not undo each other. */
async function toChange(act: Act, entryId: string, seen: Span): Promise<Entry> {
  const entry = await findEntry(act.tx, act.session, entryId);
  if (entry === undefined || entry.removedAt !== null) refuse('not_found');
  if (!same(entry, seen)) refuse('changed');
  return entry;
}

export async function fixEntry(
  act: Act,
  input: Span & { readonly entryId: string; readonly seen: Span; readonly reason: string },
): Promise<Done> {
  const { entryId, seen, inAt, outAt, reason } = input;
  await lockStaff(act);
  const isSame = (one: Change) =>
    one.kind === 'fixed' && one.entryId === entryId && same(one, input);
  const before = await repeated(act, isSame);
  if (before) return before;
  const old = await toChange(act, entryId, seen);
  if (same(old, input)) refuse('no_change');
  checkSpan(act, input);
  if (await clashes(act, old.staffId, input, entryId)) refuse('overlaps');
  const next = { ...old, inAt, outAt, day: businessDate(inAt) };
  const entry = await write(act, next, { kind: 'fixed', reason }, false);
  await inLog(act, 'fixed', entry);
  return { entry, repeat: false };
}

export async function removeEntry(
  act: Act,
  { entryId, seen, reason }: { entryId: string; seen: Span; reason: string },
): Promise<Done> {
  await lockStaff(act);
  const isSame = (one: Change) => one.kind === 'removed' && one.entryId === entryId;
  const before = await repeated(act, isSame);
  if (before) return before;
  const old = await toChange(act, entryId, seen);
  const next = { ...old, removedAt: act.at };
  const entry = await write(act, next, { kind: 'removed', reason }, false);
  await inLog(act, 'removed', entry);
  return { entry, repeat: false };
}

export interface FileRow extends Span {
  readonly id: string;
  readonly staffId: string;
}

/**
 * Entries from the file of a fingerprint machine. One that shares time with what is there is left out,
 * also if that was removed, so the same file twice changes nothing.
 */
export async function addFromFile(
  act: Act,
  rows: readonly FileRow[],
  names: readonly { readonly fileName: string; readonly staffId: string }[],
): Promise<{ added: number; there: number; wrong: number }> {
  const { tx, session, changeId } = act;
  const { tenantId } = session;
  await lockStaff(act);
  await mustKnow(
    act,
    [...rows, ...names].map((one) => one.staffId),
  );
  const f = t.fileNames;
  for (const { fileName, staffId } of names) {
    await tx
      .insert(f)
      .values({ tenantId, id: crypto.randomUUID(), fileName, staffId })
      .onConflictDoUpdate({ target: [f.tenantId, f.fileName], set: { staffId } });
  }
  const sum = { added: 0, there: 0, wrong: 0 };
  for (const row of rows) {
    const { id, staffId, inAt, outAt } = row;
    const [known] = await tx
      .select({ id: e.id })
      .from(e)
      .where(
        and(
          eq(e.tenantId, tenantId),
          sql`(${e.id} = ${id} OR (${e.staffId} = ${staffId} AND ${e.inAt} = ${inAt.toISOString()}::timestamptz))`,
        ),
      )
      .limit(1);
    if (known || (await clashes(act, staffId, row))) {
      sum.there += 1;
      continue;
    }
    const tooLong = outAt !== null && outAt.getTime() - inAt.getTime() > LONGEST_ENTRY_MS;
    const tooOld = act.at.getTime() - inAt.getTime() > OLDEST_MS;
    if (
      inAt > act.at ||
      (outAt !== null && (outAt > act.at || outAt <= inAt)) ||
      tooLong ||
      tooOld
    ) {
      sum.wrong += 1;
      continue;
    }
    await write(
      act,
      { ...begun(act, id, staffId, session.outletId ?? null, inAt), outAt },
      { kind: 'file', id },
      true,
    );
    sum.added += 1;
  }
  if (sum.added > 0) {
    await act.log({
      ...{ action: 'attendance.file_added', recordId: changeId },
      details: { entries: sum.added },
    });
  }
  return sum;
}

/** Stays of these days, the earliest first. */
export const entriesOf = (
  tx: Tx,
  { tenantId }: TenantSession,
  { fromDay, toDay, staffId }: { fromDay: string; toDay: string; staffId?: string },
) =>
  tx
    .select()
    .from(e)
    .where(
      and(
        ...[eq(e.tenantId, tenantId), isNull(e.removedAt), gte(e.day, fromDay), lte(e.day, toDay)],
        staffId === undefined ? undefined : eq(e.staffId, staffId),
      ),
    )
    .orderBy(asc(e.inAt), asc(e.id));

/** Everyone who has not checked out, also those who forgot to. */
export const openEntries = (tx: Tx, { tenantId }: TenantSession) =>
  tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, tenantId), isNull(e.outAt), isNull(e.removedAt)))
    .orderBy(asc(e.inAt), asc(e.id));
