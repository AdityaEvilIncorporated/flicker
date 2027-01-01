import { AppError } from '@flicker/station';
import { readSettings } from '@flicker/station/settings';
import { and, eq, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { shiftsManifest } from '../manifest';
import { needsManager, type CloseBody, type MoveBody, type OpenBody } from '../offline-bodies';
import {
  catchUp,
  claimForShift,
  drawerSums,
  holders,
  readAgain,
  shouldBe,
  startAccount,
  sweep,
  unsweep,
} from './ledger';
import {
  findDevice,
  findShift,
  indiaDay,
  lastClosed,
  lockAccount,
  openShiftAt,
  refuse,
  type Act,
  type Shift,
} from './store';

/** After this long without a shift, cash that moved in between is not laid at anybody's door. */
const BREAK_MS = 7 * 86_400_000;

export interface Done {
  readonly shift: Shift;
  readonly repeat: boolean;
}

async function shiftAgain({ tx, session }: Act, id: string): Promise<Shift> {
  const shift = await findShift(tx, session, id);
  return shift ?? refuse('not_found');
}

export async function openShift(act: Act, { openingPaise }: OpenBody): Promise<Done> {
  const { tx, session, changeId, staffId, deviceId, at, offline } = act;
  const { tenantId } = session;
  // A drawer stands at a counter, so it belongs to a shared device.
  if (staffId === null || deviceId === null) throw new AppError('DEVICE_REQUIRED');
  const account = await lockAccount(act);
  if (account === undefined) {
    await startAccount(act, at);
    await lockAccount(act);
  }
  const earlier = await findShift(tx, session, changeId);
  if (earlier !== undefined) {
    if (earlier.deviceId !== deviceId || earlier.openingPaise !== openingPaise) refuse('id_used');
    return { shift: earlier, repeat: true };
  }
  const open = await openShiftAt(tx, session, deviceId);
  if (open !== undefined) refuse('shift_open');
  const device = await findDevice(tx, session, deviceId);
  if (device === undefined) throw new AppError('DEVICE_REQUIRED');
  const s = t.shifts;
  const last = await lastClosed(tx, session);
  const [running] = await tx
    .select({ id: s.id })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), isNull(s.closedAt)))
    .limit(1);
  if (
    running === undefined &&
    last?.closedAt &&
    at.getTime() - last.closedAt.getTime() > BREAK_MS
  ) {
    await startAccount(act, at);
  } else if (account !== undefined && at < account.countingSince) {
    // Another counter's later shift was heard of first. The counting began with this one.
    const isSamePeriod = account.countingSince.getTime() - at.getTime() <= BREAK_MS;
    await (isSamePeriod ? startAccount(act, at) : readAgain(act, at));
  }
  await catchUp(act);
  await tx.insert(s).values({
    ...{ tenantId, id: changeId, deviceId, deviceName: device.name, outletId: device.outletId },
    ...{ openedBy: staffId, openedAt: at, openingPaise, madeOffline: offline },
  });
  const shift = await shiftAgain(act, changeId);
  await claimForShift(act, shift);
  await act.log({ action: 'shifts.opened', recordId: changeId, amountPaise: openingPaise }, null);
  return { shift, repeat: false };
}

/** The shift, if this person may change its drawer from here. */
async function drawerOf(act: Act, shiftId: string): Promise<Shift> {
  const shift = await shiftAgain(act, shiftId);
  if (shift.deviceId !== act.deviceId && !act.isManager) refuse('other_counter');
  return shift;
}

/** Petty cash paid out, change brought, or cash put in the safe. */
export async function moveCash(
  act: Act,
  { shiftId, approvalId, ...move }: MoveBody & { readonly approvalId: string | null },
): Promise<Done & { readonly review?: string }> {
  const { tx, session, changeId, at, staffId, offline } = act;
  const { tenantId } = session;
  await lockAccount(act);
  const shift = await drawerOf(act, shiftId);
  const m = t.moves;
  const [earlier] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, tenantId), eq(m.id, changeId)));
  if (earlier !== undefined) {
    const same =
      earlier.shiftId === shiftId &&
      earlier.kind === move.kind &&
      earlier.amountPaise === move.amountPaise;
    if (!same) refuse('id_used');
    return { shift, repeat: true };
  }
  // Without internet the cash moved long ago, so it is kept. The closed shift stays as it was counted.
  if (shift.closedAt !== null && !offline) refuse('shift_closed');
  const { pettyCashLimit } = await readSettings(tx, session, shiftsManifest);
  const approvedBy = needsManager(move, pettyCashLimit)
    ? await act.approve({
        ...{ action: 'cash.adjust', recordId: changeId, amountPaise: move.amountPaise },
        approvalId,
      })
    : null;
  await tx.insert(m).values({
    ...{ tenantId, id: changeId, shiftId, ...move, staffId, approvedBy },
    ...{ at, day: indiaDay(at), madeOffline: offline },
  });
  await act.log(
    {
      action: 'shifts.cash_moved',
      recordId: changeId,
      amountPaise: move.amountPaise,
      details: { shift: shiftId, kind: move.kind },
    },
    approvedBy,
  );
  return { shift, repeat: false, ...(shift.closedAt !== null ? { review: 'shift_closed' } : {}) };
}

/** Typed wrongly. It stays in the list, and the drawer is as if it had never been. */
export async function undoMove(
  act: Act,
  { moveId, approvalId }: { readonly moveId: string; readonly approvalId: string | null },
): Promise<Done> {
  const { tx, session, at, staffId } = act;
  await lockAccount(act);
  const m = t.moves;
  const mine = and(eq(m.tenantId, session.tenantId), eq(m.id, moveId));
  const [move] = await tx.select().from(m).where(mine);
  if (move === undefined) refuse('not_found');
  const shift = await drawerOf(act, move.shiftId);
  if (move.undoneAt !== null) return { shift, repeat: true };
  if (shift.closedAt !== null) refuse('shift_closed');
  const { amountPaise } = move;
  const about = { action: 'cash.adjust', recordId: moveId, amountPaise } as const;
  const approvedBy = await act.approve({ ...about, approvalId });
  await tx
    .update(m)
    .set({ undoneAt: at, undoneBy: staffId, undoneApprovedBy: approvedBy })
    .where(mine);
  await act.log(
    { action: 'shifts.move_undone', recordId: moveId, amountPaise, details: { kind: move.kind } },
    approvedBy,
  );
  return { shift, repeat: false };
}

/** Somebody brings the cash they have on them to this counter. */
export async function takeHandover(
  act: Act,
  wanted: {
    readonly shiftId: string;
    readonly staffId: string;
    /** What the screen says they hold. If that changed, nothing is saved. */
    readonly heldPaise: number;
    readonly countedPaise: number;
    readonly reason: string | null;
  },
): Promise<Done> {
  const { tx, session, changeId, at } = act;
  const { tenantId } = session;
  const { shiftId, staffId: fromStaffId, heldPaise, countedPaise, reason } = wanted;
  const account = await catchUp(act);
  const shift = await drawerOf(act, shiftId);
  const h = t.handovers;
  const [earlier] = await tx
    .select()
    .from(h)
    .where(and(eq(h.tenantId, tenantId), eq(h.id, changeId)));
  if (earlier !== undefined) {
    const same =
      earlier.shiftId === shiftId &&
      earlier.fromStaffId === fromStaffId &&
      earlier.countedPaise === countedPaise;
    if (!same) refuse('id_used');
    return { shift, repeat: true };
  }
  if (account === undefined) refuse('not_found');
  if (shift.closedAt !== null) refuse('shift_closed');
  const [holder] = await holders(tx, session, account.countingSince, fromStaffId);
  const now = holder?.heldPaise ?? 0;
  if (now !== heldPaise) refuse('held_changed', { heldPaise: now });
  if (holder === undefined) refuse('holds_nothing');
  if (countedPaise !== heldPaise && reason === null) refuse('reason_needed');
  await tx.insert(h).values({
    ...{ tenantId, id: changeId, shiftId, fromStaffId, expectedPaise: heldPaise, countedPaise },
    ...{ reason: countedPaise === heldPaise ? null : reason, at },
    ...{ staffId: act.staffId, deviceId: act.deviceId },
  });
  await sweep(act, fromStaffId, changeId, account.countingSince);
  await act.log(
    {
      action: 'shifts.handed_over',
      recordId: changeId,
      amountPaise: countedPaise,
      details: { shift: shiftId, from: fromStaffId, heldPaise },
    },
    null,
  );
  return { shift, repeat: false };
}

/** Counted or typed wrongly: they hold the cash again, and it is handed over anew. */
export async function undoHandover(
  act: Act,
  { handoverId, approvalId }: { readonly handoverId: string; readonly approvalId: string | null },
): Promise<Done> {
  const { tx, session, at, staffId } = act;
  await lockAccount(act);
  const h = t.handovers;
  const mine = and(eq(h.tenantId, session.tenantId), eq(h.id, handoverId));
  const [handover] = await tx.select().from(h).where(mine);
  if (handover === undefined) refuse('not_found');
  const shift = await drawerOf(act, handover.shiftId);
  if (handover.undoneAt !== null) return { shift, repeat: true };
  if (shift.closedAt !== null) refuse('shift_closed');
  const amountPaise = handover.countedPaise;
  const about = { action: 'cash.adjust', recordId: handoverId, amountPaise } as const;
  const approvedBy = await act.approve({ ...about, approvalId });
  await tx
    .update(h)
    .set({ undoneAt: at, undoneBy: staffId, undoneApprovedBy: approvedBy })
    .where(mine);
  await unsweep(act, handoverId);
  await act.log(
    { action: 'shifts.handover_undone', recordId: handoverId, amountPaise },
    approvedBy,
  );
  return { shift, repeat: false };
}

/** Closes the drawer with what was counted. Only then does anyone learn what should have been there. */
export async function closeShift(
  act: Act,
  { shiftId, countedPaise, salesPaise }: CloseBody,
): Promise<Done> {
  const { tx, session, changeId, staffId, at } = act;
  const account = await catchUp(act);
  const shift = await drawerOf(act, shiftId);
  if (shift.closedAt !== null) {
    if (shift.closeId !== changeId) refuse('shift_closed');
    if (shift.countedPaise !== countedPaise) refuse('id_used');
    return { shift, repeat: true };
  }
  const knowsSales = account?.knowsSales ?? false;
  const typed = knowsSales ? null : salesPaise;
  const sums = await drawerSums(tx, session, shiftId);
  const isKnown = knowsSales || typed !== null;
  const expectedPaise = isKnown ? shouldBe(shift.openingPaise, sums) + (typed ?? 0) : null;
  // A device whose clock was put back must not end a shift before it began.
  const closedAt = at < shift.openedAt ? shift.openedAt : at;
  const s = t.shifts;
  await tx
    .update(s)
    .set({
      ...{ closeId: changeId, closedBy: staffId, closedAt, day: indiaDay(closedAt) },
      ...{ countedPaise, salesPaise: typed, ...sums, expectedPaise },
    })
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, shiftId)));
  await act.log(
    {
      action: 'shifts.closed',
      recordId: shiftId,
      amountPaise: countedPaise,
      details: expectedPaise === null ? {} : { differencePaise: countedPaise - expectedPaise },
    },
    null,
  );
  return { shift: await shiftAgain(act, shiftId), repeat: false };
}

export const differenceOf = ({ countedPaise, expectedPaise }: Shift): number | null =>
  countedPaise === null || expectedPaise === null ? null : countedPaise - expectedPaise;

/** Why the drawer was short or over. Given once. */
export async function giveReason(
  act: Act,
  { shiftId, reason }: { readonly shiftId: string; readonly reason: string },
): Promise<Done> {
  const { tx, session, staffId, at } = act;
  await lockAccount(act);
  const shift = await shiftAgain(act, shiftId);
  if (!act.isManager && ![shift.openedBy, shift.closedBy].includes(staffId))
    refuse('other_counter');
  if (shift.reason !== null) {
    if (shift.reason !== reason) refuse('reason_given');
    return { shift, repeat: true };
  }
  if (!differenceOf(shift)) refuse('no_difference');
  const s = t.shifts;
  await tx
    .update(s)
    .set({ reason, reasonBy: staffId, reasonAt: at })
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, shiftId)));
  await act.log({ action: 'shifts.reason_given', recordId: shiftId }, null);
  return { shift: await shiftAgain(act, shiftId), repeat: false };
}
