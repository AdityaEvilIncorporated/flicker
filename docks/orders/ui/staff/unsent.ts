import { reasonText, type DeviceRecord, type OpenRecord } from '@flicker/dock-sdk/ui';
import type {
  OfflineCancel,
  OfflineLines,
  OfflineOrder,
  OfflinePaid,
  OfflineStage,
} from '../../offline-bodies';
import { FINISHED, type Order, type OrderLine, type Stage } from './model';
import { REASONS } from './reasons';

/** Orders as the server gave them, with what this device saved since. Pure, so it is tested alone. */

export interface ShownOrder extends Order {
  /**
   * For an order the server does not have: only on this device, held for a manager, or refused.
   * Nothing can be done to the last two here.
   */
  where?: 'device' | 'held' | 'refused';
  /** Something about it is on this device only. */
  unsent: boolean;
  /** What staff should know or look at, in plain words. */
  notes: string[];
}

export interface PayRules {
  counterPayFirst: boolean;
  kitchenAfterPayment: boolean;
}

const KIND = {
  add: 'orders.order.add',
  lines: 'orders.order.add_lines',
  paid: 'orders.order.mark_paid',
  stage: 'orders.order.set_stage',
  cancel: 'orders.order.cancel',
} as const;

const WHAT: Record<string, string> = {
  [KIND.lines]: 'Added items are not on it yet',
  [KIND.paid]: 'A payment is not on it yet',
  [KIND.stage]: 'Its last status was not saved',
  [KIND.cancel]: 'What was cancelled is still on it',
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Enough to draw it. It may come from an older or newer app. */
const hasLines = (body: unknown): body is { lines: OfflineOrder['lines'] } =>
  isObject(body) &&
  Array.isArray(body['lines']) &&
  body['lines'].every(
    (l) =>
      isObject(l) &&
      typeof l['lineId'] === 'string' &&
      typeof l['name'] === 'string' &&
      typeof l['linePaise'] === 'number' &&
      Array.isArray(l['choices']) &&
      isObject(l['amount']),
  );

const orderIdOf = (record: { kind: string; id: string; body: unknown }): string | undefined => {
  if (record.kind === KIND.add) return record.id;
  const id = isObject(record.body) ? record.body['orderId'] : undefined;
  return typeof id === 'string' ? id : undefined;
};

const toLine = (l: OfflineOrder['lines'][number]): OrderLine => ({ ...l, cancelled: null });
const sum = (lines: readonly OrderLine[]) =>
  lines.reduce((total, l) => total + (l.cancelled === null ? l.linePaise : 0), 0);

function begin(
  record: { id: string; madeAt: string; body: unknown },
  rules: PayRules,
): ShownOrder | undefined {
  if (!hasLines(record.body)) return undefined;
  const body = record.body as OfflineOrder;
  const place = body.place ?? null;
  const phone = body.phone ?? null;
  const payFirst =
    rules.counterPayFirst && place === null && phone === null && body.channel !== 'delivery';
  const lines = body.lines.map(toLine);
  return {
    orderId: record.id,
    channel: body.channel,
    kind: place ? 'table' : phone ? 'phone' : body.channel === 'dine_in' ? 'counter' : body.channel,
    place,
    stage: payFirst && rules.kitchenAfterPayment ? 'waiting' : 'accepted',
    token: body.token ? `${body.token.letter}-${body.token.number}` : null,
    tokenDoubtful: false,
    markedPaid: false,
    markedPaidPaise: 0,
    payFirst,
    note: body.note ?? null,
    placedAt: record.madeAt,
    createdAt: record.madeAt,
    closedAt: null,
    pickupAt: phone?.pickupAt ?? null,
    remindAt: null,
    customerId: phone?.customerId ?? null,
    practice: body.practice === true,
    lines,
    totalPaise: sum(lines),
    unsent: false,
    notes: [],
  };
}

/** The order with one change that the server's answer did not have yet. */
function apply(
  order: ShownOrder,
  { id, kind, body, madeAt: at }: Pick<DeviceRecord, 'id' | 'kind' | 'body' | 'madeAt'>,
): ShownOrder {
  if (kind === KIND.lines && hasLines(body) && (body as OfflineLines).guestsDecide === true) {
    const { lines } = body as OfflineLines;
    const { asks = true, waiting = [], declined = null } = order.guests ?? {};
    const there = new Set(
      [...order.lines, ...waiting.flatMap((q) => q.lines)].map((l) => l.lineId),
    );
    if (lines.some((l) => there.has(l.lineId))) return order;
    const totalPaise = lines.reduce((total, l) => total + l.linePaise, 0);
    const asked = { changeId: id, lines, totalPaise };
    return { ...order, guests: { asks, waiting: [...waiting, asked], declined } };
  }
  if (kind === KIND.lines && hasLines(body)) {
    const there = new Set(order.lines.map((l) => l.lineId));
    const added = (body as OfflineLines).lines.filter((l) => !there.has(l.lineId)).map(toLine);
    if (added.length === 0) return order;
    const lines = [...order.lines, ...added];
    const totalPaise = sum(lines);
    return {
      ...order,
      lines,
      totalPaise,
      markedPaid: order.markedPaid && order.markedPaidPaise >= totalPaise,
      stage: order.stage === 'ready' ? 'preparing' : order.stage,
    };
  }
  if (kind === KIND.paid) {
    const { amountPaise } = body as OfflinePaid;
    if (order.markedPaid || typeof amountPaise !== 'number') return order;
    const markedPaidPaise = order.markedPaidPaise + amountPaise;
    const markedPaid = markedPaidPaise >= order.totalPaise;
    return {
      ...order,
      markedPaidPaise,
      markedPaid,
      stage: markedPaid && order.stage === 'waiting' ? 'accepted' : order.stage,
    };
  }
  if (kind === KIND.stage) {
    const stage = (body as OfflineStage).stage as Stage;
    return FINISHED.has(order.stage) ? order : { ...order, stage };
  }
  if (kind === KIND.cancel) {
    const { lineIds, reason } = body as OfflineCancel;
    if (!Array.isArray(lineIds) || FINISHED.has(order.stage)) return order;
    const lines = order.lines.map((l) =>
      l.cancelled === null && lineIds.includes(l.lineId) ? { ...l, cancelled: { at, reason } } : l,
    );
    const totalPaise = sum(lines);
    if (lines.every((l) => l.cancelled !== null)) {
      return { ...order, lines, totalPaise, stage: 'cancelled' };
    }
    const markedPaid = order.markedPaidPaise > 0 && order.markedPaidPaise >= totalPaise;
    return {
      ...order,
      lines,
      totalPaise,
      markedPaid,
      stage: markedPaid && order.stage === 'waiting' ? 'accepted' : order.stage,
    };
  }
  return order;
}

export interface OnDevice {
  /** When the answer with these orders was asked for. Undefined: there is none. */
  loadedAt: number | undefined;
  /** What this device saved, oldest first. */
  records: readonly DeviceRecord[];
  /** What the server holds or wants looked at. */
  open: readonly OpenRecord[];
  rules: PayRules;
}

/**
 * The orders of one answer, together with what this device knows and that answer does not. Newest
 * first, as the server lists them. An order is never there twice: its id is the record's id.
 */
export function withDevice(
  orders: readonly Order[],
  { loadedAt, records, open, rules }: OnDevice,
): ShownOrder[] {
  const listed = new Map<string, ShownOrder>(
    orders.map((o) => [o.orderId, { ...o, unsent: false, notes: [] }]),
  );
  const started = new Map<string, ShownOrder>();
  const read = (id: string) => listed.get(id) ?? started.get(id);
  const write = (order: ShownOrder) =>
    (listed.has(order.orderId) ? listed : started).set(order.orderId, order);

  for (const record of open) {
    if (record.kind !== KIND.add || record.status !== 'held' || listed.has(record.id)) continue;
    // The server may keep the content to itself. This device then shows its own copy.
    const own = records.find((r) => r.id === record.id);
    const order = begin(hasLines(record.body) || !own ? record : own, rules);
    if (order) write({ ...order, where: 'held' });
  }

  for (const { id, kind, body, madeAt, state, sentAt, outcome } of records) {
    const orderId = orderIdOf({ id, kind, body });
    if (orderId === undefined || state === 'seen') continue;
    const waiting = state === 'waiting';
    if (state === 'sent') {
      const took = outcome?.status === 'saved' || outcome?.status === 'review';
      const isNews = loadedAt !== undefined && sentAt !== undefined && sentAt >= loadedAt;
      if (!took || !isNews) continue;
    }
    const order = read(orderId);
    if (kind === KIND.add) {
      if (order) continue;
      const added = begin({ id, madeAt, body }, rules);
      if (!added) continue;
      if (state === 'stuck') {
        write({ ...added, where: 'refused', notes: ['The server refused it. It is only here.'] });
      } else write(waiting ? { ...added, where: 'device', unsent: true } : added);
    } else if (order) {
      if (state === 'stuck') {
        write({ ...order, notes: [...order.notes, `${WHAT[kind] ?? ''}: the server refused it.`] });
      } else {
        const next = apply(order, { id, kind, body, madeAt });
        write(waiting ? { ...next, unsent: true } : next);
      }
    }
  }

  for (const record of open) {
    const orderId = orderIdOf(record);
    const order = orderId === undefined ? undefined : read(orderId);
    if (!order) continue;
    const why = reasonText(record.reason, REASONS);
    const what = record.status === 'held' && record.kind !== KIND.add ? WHAT[record.kind] : '';
    write({ ...order, notes: [...order.notes, what ? `${what}: ${why}` : why] });
  }
  return [...[...started.values()].reverse(), ...listed.values()];
}

/** Whether it still belongs among the open orders: the server has not said so of what was added. */
export const staysOpen = (o: ShownOrder): boolean =>
  o.unsent ||
  o.where !== undefined ||
  o.notes.length > 0 ||
  !(o.stage === 'cancelled' || (FINISHED.has(o.stage) && o.markedPaid));

/** The server holds or refused it: nothing can be done to it here. */
export const isStopped = (o: ShownOrder): boolean => o.where === 'held' || o.where === 'refused';

/** The party of an order that is only on this device: a second order for the table joins it. */
export const partyOnDevice = (orders: readonly ShownOrder[], tableId: string): string | undefined =>
  orders.find((o) => o.where === 'device' && o.place?.placeId === tableId)?.place?.sittingId;
