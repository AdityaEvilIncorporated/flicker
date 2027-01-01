import { answerCalls, type AnswerContext } from '@flicker/dock-sdk';
import { isOpenOrder, ordersCalls, tablesCalls } from '@flicker/schemas';
import { recordActivity } from '@flicker/station/activity';
import { can, useApproval, type Principal } from '@flicker/station/staff';
import { AppError } from '@flicker/station';
import { eq, inArray } from 'drizzle-orm';
import * as t from '../db/schema';
import {
  addLines,
  beginOrder,
  cancelLine,
  confirmPlace,
  findSent,
  markPartPaid,
  undoMarks,
  type Act,
  type Approve,
} from './orders';
import { findOrder, findOrders, Refused, refuse, toView } from './store';
import { listCancelledItems, sumOrderDays, sumOrderHours, sumOrderItems } from './sums';

/** Asked by someone signed in: lets through who may cancel alone, else spends a manager's approval. */
export function approveBy(
  principal: Principal,
  act: Pick<Act, 'tx' | 'at'>,
  approvalId: string | null,
): Approve {
  return async (about) => {
    if (can(principal.role, 'orders.cancel_accepted')) return undefined;
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval');
    try {
      const { approvedBy } = await useApproval(
        act.tx,
        principal,
        { approvalId, action: 'orders.cancel_accepted', ...about },
        act.at,
      );
      return approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') refuse('needs_approval');
      throw err;
    }
  };
}

/** For whoever sent a request to this dock or to one that asks it. */
export const whoIs = (principal: Principal, tx: Act['tx']) =>
  ({
    source: 'staff',
    staffId: principal.kind === 'staff' ? principal.staffId : null,
    deviceId: principal.kind === 'staff' ? principal.device.id : null,
    log: (activity, approvedBy) =>
      recordActivity(tx, principal, {
        ...activity,
        ...(approvedBy !== undefined ? { approvedBy } : {}),
      }),
  }) satisfies Partial<Act>;

const nobody = {
  staffId: null,
  deviceId: null,
  log: () => Promise.resolve(),
} satisfies Partial<Act>;

function actFor({ tx, session, caller, callDock }: AnswerContext, changeId: string, at: Date): Act {
  return {
    tx,
    session,
    changeId,
    at,
    offline: false,
    tables: callDock('tables', tablesCalls),
    ...(caller.kind === 'staff' ? whoIs(caller.principal, tx) : { source: caller.kind, ...nobody }),
  };
}

/** Gives a refusal back as an answer when the contract has it. Anything else is a mistake here. */
async function answered<V, const R extends string>(
  reasons: readonly R[],
  work: () => Promise<V>,
): Promise<{ ok: true; value: V } | { ok: false; refusal: { reason: R } }> {
  try {
    return { ok: true, value: await work() };
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    const reason = reasons.find((r) => r === err.refusal.reason);
    if (reason === undefined) throw err;
    return { ok: false, refusal: { reason } };
  }
}

/** What other docks may ask this one. */
export const ordersOffer = (now: () => Date) =>
  answerCalls(ordersCalls)({
    takeOrder: {
      staff: 'orders.take',
      answer: (context, input) =>
        answered(['id_used', 'table_closed'], async () => {
          const act = actFor(context, input.changeId, now());
          const { orderId, place } = input;
          const earlier = await findSent(act, {
            orderId,
            channel: input.channel,
            place,
            phone: null,
            note: input.note,
            draft: false,
            practice: input.practice ?? false,
            lines: input.lines,
          });
          const { order } =
            earlier !== undefined
              ? { order: earlier }
              : await beginOrder(
                  act,
                  {
                    orderId,
                    channel: input.channel,
                    phone: null,
                    place: place === null ? null : await confirmPlace(act, place),
                    note: input.note,
                    lines: input.lines,
                    draft: false,
                    remindAt: null,
                    token: null,
                    accepted: true,
                    practice: input.practice ?? false,
                    begunAt: input.begunAt !== undefined ? new Date(input.begunAt) : null,
                  },
                  { counterPayFirst: false, kitchenAfterPayment: false },
                );
          const { stage, token } = toView(order);
          return { orderId, stage, token };
        }),
    },

    addLines: {
      staff: 'orders.take',
      answer: (context, input) =>
        answered(
          ['id_used', 'not_found', 'order_closed', 'table_closed', 'order_full'],
          async () => {
            const { orderId, lines } = input;
            const act = actFor(context, input.changeId, now());
            await addLines(act, orderId, lines, async () => lines);
            return { orderId, lineIds: lines.map((l) => l.lineId) };
          },
        ),
    },

    cancelLine: {
      staff: 'orders.take',
      answer: (context, input) =>
        answered(['not_found', 'order_closed', 'needs_approval'], async () => {
          const { caller } = context;
          if (caller.kind !== 'staff') refuse('needs_approval');
          const act = actFor(context, input.changeId, now());
          const { orderId, lineId, approvalId } = input;
          await cancelLine(act, input, approveBy(caller.principal, act, approvalId));
          return { orderId, lineId };
        }),
    },

    markPaid: {
      staff: 'payments.collect',
      answer: (context, input) =>
        answered(['not_found', 'id_used'], async () => {
          const { orderId, amountPaise, method } = input;
          const act = actFor(context, input.changeId, now());
          const { order } = await markPartPaid(act, { orderId, amountPaise, method });
          return { orderId, markedPaid: toView(order).markedPaid };
        }),
    },

    undoPaid: {
      staff: 'payments.collect',
      answer: (context, input) =>
        answered(['not_found', 'id_used'], async () => {
          const { orderId, markIds } = input;
          const order = await undoMarks(actFor(context, input.changeId, now()), {
            orderId,
            markIds,
          });
          return { orderId, markedPaid: toView(order).markedPaid };
        }),
    },

    listOpenOrders: {
      staff: 'any_role',
      async answer({ tx, session }, { sittingIds }) {
        const found = await findOrders(tx, session, inArray(t.orders.sittingId, sittingIds));
        return { ok: true, value: { orders: found.map(toView).filter(isOpenOrder) } };
      },
    },

    listSittingOrders: {
      staff: 'any_role',
      async answer({ tx, session }, { sittingId }) {
        const found = await findOrders(tx, session, eq(t.orders.sittingId, sittingId));
        return { ok: true, value: { orders: found.map(toView) } };
      },
    },

    readOrder: {
      staff: 'any_role',
      async answer({ tx, session }, { orderId }) {
        const order = await findOrder(tx, session, orderId);
        if (order === undefined) return { ok: false, refusal: { reason: 'not_found' } };
        return { ok: true, value: toView(order) };
      },
    },

    isTakingOrders: {
      staff: 'any_role',
      // The base refuses for this dock when it is not on.
      answer: async () => ({ ok: true, value: { taking: true } }),
    },

    sumOrderDays: {
      staff: 'reports.view',
      answer: async ({ tx, session }, span) => ({
        ok: true,
        value: { rows: await sumOrderDays(tx, session, span) },
      }),
    },
    sumOrderItems: {
      staff: 'reports.view',
      answer: async ({ tx, session }, span) => ({
        ok: true,
        value: { items: await sumOrderItems(tx, session, span) },
      }),
    },
    sumOrderHours: {
      staff: 'reports.view',
      answer: async ({ tx, session }, span) => ({
        ok: true,
        value: { hours: await sumOrderHours(tx, session, span) },
      }),
    },
    listCancelledItems: {
      staff: 'reports.view',
      answer: async ({ tx, session }, wanted) => ({
        ok: true,
        value: await listCancelledItems(tx, session, wanted),
      }),
    },
  });
