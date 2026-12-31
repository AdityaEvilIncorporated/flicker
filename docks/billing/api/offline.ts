import { financialYear, type FullBill } from '@flicker/money';
import { ordersCalls, printingCalls, type OrderView } from '@flicker/schemas';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import { isAboveLimit, lastSequence, workOut } from '../calc';
import { offlineBill, offlineChargeOff, offlineSplit, type OfflineBill } from '../offline-bodies';
import { splitBill, takeChargeOff } from './changes';
import {
  addsToOldBill,
  findBilled,
  insertBill,
  isOlder,
  isSameBill,
  lockOrders,
  type DeviceAct,
} from './issue';
import { printChanged, printNew } from './print';
import {
  checkBusiness,
  findRules,
  isNumberTaken,
  keepBusiness,
  keepSeries,
  newestRules,
  ownsSeries,
  sameRules,
  saveRules,
  taxTypeFits,
  wasRestored,
} from './setup';
import { findBill, lock, Refused } from './store';

/**
 * What a device may save without internet and send later. The guest already holds the paper, so a
 * bill is saved exactly as it was given, or waits for a manager. Its record id is the bill's id.
 *
 * What a manager may accept: numbers from an unknown device or year, details the server lost in a
 * restore, and a second bill for the same food, which is then void from the start. What nobody can: a
 * wrong amount, a number that is taken, and a bill for a practice order.
 */
const actFor = ({ tx, session, record, staffId, log }: SyncContext): DeviceAct => ({
  tx,
  session,
  changeId: record.id,
  at: record.madeAt,
  now: new Date(),
  staffId,
  deviceId: record.deviceId,
  offline: true,
  // The base adds who approved it.
  log: (activity) => log(activity),
});

/** What would be refused with internet waits for a manager here. Nothing is thrown away. */
async function orHold(work: () => Promise<unknown>): Promise<undefined> {
  try {
    await work();
    return undefined;
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    const { reason } = err.refusal;
    throw new SyncHold(reason === 'not_found' ? 'missing_record' : reason);
  }
}

/** Undefined when the bill on paper is not worked out right. */
function workedOut(body: OfflineBill): FullBill | undefined {
  try {
    const { rules, lines, discount } = body;
    const bill = workOut({ rules, lines, discount, serviceCharge: body.serviceCharge !== null });
    return bill.total === body.totalPaise ? bill : undefined;
  } catch (err) {
    if (err instanceof RangeError) return undefined;
    throw err;
  }
}

/** Whether what was billed is what Orders has. */
function compareOrders(
  { lines }: OfflineBill,
  found: ReadonlyMap<string, OrderView | 'not_found' | 'not_available'>,
): string | undefined {
  let review: string | undefined;
  for (const line of lines) {
    const order = line.orderId === null ? undefined : found.get(line.orderId);
    if (order === undefined) continue;
    if (typeof order === 'string') {
      review ??= 'order_missing';
      continue;
    }
    // Practice orders never get a bill, also not with a manager's yes.
    if (order.practice === true) throw new SyncHold('practice_order');
    const there = order.lines.find((l) => l.lineId === line.lineId);
    if (
      there === undefined ||
      there.cancelled !== null ||
      there.linePaise !== line.linePaise ||
      there.name !== line.name ||
      (there.taxClass !== null && there.taxClass !== line.taxClass)
    ) {
      review = 'order_changed';
    }
  }
  return review;
}

async function saveOfflineBill(
  context: SyncContext,
  body: OfflineBill,
): Promise<{ review: string } | undefined> {
  const act = actFor(context);
  const { tx, session, accepted } = context;
  const { number, business, rules } = body;
  const billId = context.record.id;
  const holdUnlessAccepted = (reason: string) => {
    if (!accepted) throw new SyncHold(reason);
  };

  await lock(act, `bill:${billId}`);
  const earlier = await findBill(tx, session, billId);
  if (earlier !== undefined) {
    if (!isSameBill(earlier, body)) throw new SyncHold('id_used');
    return undefined;
  }
  const bill = workedOut(body);
  if (bill === undefined) throw new SyncHold('amount_wrong');
  if (!taxTypeFits(rules.regime, business.gstin)) throw new SyncHold('tax_type_mismatch');
  if (body.buyer !== null && rules.regime === 'unregistered') throw new SyncHold('buyer_needs_gst');
  if (number.sequence > lastSequence(number.series)) throw new SyncHold('no_numbers_left');
  const { serviceCharge } = body;
  if (serviceCharge !== null && Date.parse(serviceCharge.agreedAt) > act.at.getTime() + 600_000) {
    throw new SyncHold('wrong_time');
  }
  if (number.financialYear !== financialYear(act.at)) holdUnlessAccepted('wrong_year');

  const orderIds = body.lines.flatMap((l) => l.orderId ?? []);
  const found = await lockOrders(act, context.callDock('orders', ordersCalls), orderIds);
  // Made while Billing was read-only: only for orders from before, as with internet. The rest waits.
  const since = context.readOnlySince ?? null;
  if (since !== null) {
    const isOpenWork = body.lines.every(({ orderId }) => {
      const order = orderId === null ? undefined : found.get(orderId);
      return typeof order === 'object' && isOlder(order, since);
    });
    const added = await addsToOldBill(act, {
      lineIds: body.lines.flatMap((l) => l.lineId ?? []),
      correctsBillId: null,
      discount: body.discount,
      serviceCharge: serviceCharge !== null,
    });
    if (!isOpenWork || added) throw new SyncHold('read_only');
  }
  let review = compareOrders(body, found);

  // Copies the server gave to the device. Only after a restore can it have lost them: otherwise the
  // device made them up, and no manager may put them on a tax invoice.
  const mayBeLost = await wasRestored(act);
  const holdUnlessLost = (reason: string) => {
    if (!mayBeLost) throw new SyncHold(reason);
    holdUnlessAccepted(reason);
  };
  await lock(act, 'setup');
  const known = await checkBusiness(act, business);
  if (known === 'different') throw new SyncHold('details_differ');
  if (known === 'unknown') {
    holdUnlessLost('details_unknown');
    await keepBusiness(act, business);
  }
  const saved = await findRules(tx, session, rules.id);
  if (saved === undefined) {
    holdUnlessLost('tax_unknown');
    await saveRules(act, rules, { fromDevice: true });
  } else if (!sameRules(saved, rules)) {
    throw new SyncHold('tax_differs');
  }
  if ((await newestRules(tx, session, act.at))?.id !== rules.id) review ??= 'old_tax_rules';

  if (!(await ownsSeries(act, act.deviceId, number.series))) {
    holdUnlessAccepted('wrong_series');
    await keepSeries(act, act.deviceId, number.series);
  }
  if (await isNumberTaken(act, number)) throw new SyncHold('number_taken');

  const billed = await findBilled(
    act,
    body.lines.flatMap((l) => l.lineId ?? []),
  );
  const [first] = billed.values();
  if (first !== undefined) holdUnlessAccepted('already_billed');

  // The base says who approved the record. Only a discount above the limit needed that.
  const approvedBy = context.approvedBy ?? null;
  const discountApprovedBy =
    body.discount !== null && isAboveLimit(rules, bill) && approvedBy !== context.staffId
      ? approvedBy
      : null;
  await insertBill(act, {
    rules,
    lines: body.lines,
    bill,
    billId,
    number,
    business,
    label: body.label,
    discount: body.discount,
    discountApprovedBy,
    agreedAt: serviceCharge?.agreedAt ?? null,
    buyer: body.buyer,
    correctsBillId: null,
    duplicate: first === undefined ? null : { of: first.billId, approvedBy },
  });
  // Whoever accepted it may have been asked about something else, such as a discount.
  if (first !== undefined) return { review: 'already_billed' };
  return review === undefined ? undefined : { review };
}

export const billingSyncKinds = [
  defineSyncKind({
    kind: 'billing.bill.issue',
    dockId: 'billing',
    finishes: true,
    permission: 'bills.issue',
    body: offlineBill,
    approval: (body) => {
      const bill = body.discount === null ? undefined : workedOut(body);
      return bill !== undefined && isAboveLimit(body.rules, bill) ? 'discounts.give' : undefined;
    },
    save: async (context, body) => {
      const { tx, session, record } = context;
      const before = await findBill(tx, session, record.id);
      const result = await saveOfflineBill(context, body);
      const bill = await findBill(tx, session, record.id);
      // The device may have printed it. Printing waits a moment for it to say so.
      if (before === undefined && bill !== undefined) {
        await printNew(context.callDock('printing', printingCalls), bill);
      }
      return result;
    },
  }),
  defineSyncKind({
    kind: 'billing.bill.split',
    dockId: 'billing',
    finishes: true,
    permission: 'payments.collect',
    body: offlineSplit,
    save: (context, body) => orHold(() => splitBill(actFor(context), body)),
  }),
  defineSyncKind({
    kind: 'billing.charge.off',
    dockId: 'billing',
    finishes: true,
    permission: 'any_role',
    body: offlineChargeOff,
    save: (context, { billId }) =>
      orHold(async () => {
        const { repeat } = await takeChargeOff(actFor(context), billId);
        const bill = await findBill(context.tx, context.session, billId);
        if (!repeat && bill !== undefined) {
          await printChanged(context.callDock('printing', printingCalls), bill);
        }
      }),
  }),
];
