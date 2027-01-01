import { answerCalls, type AnswerContext } from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, paymentsCalls, qrCalls } from '@flicker/schemas';
import * as t from '../db/schema';
import { putOnAccount, readAccount, takeOffAccount } from './account';
import { listCash, listUnpaid, undoOtherCash } from './cash';
import { groupOf, moneyOf, owedOn, Refused, type Work } from './store';
import { sumDays, sumMoves } from './sums';

const workOf = ({ tx, session, callDock }: AnswerContext, changeId: string): Work => ({
  ...{ tx, session, changeId },
  billing: callDock('billing', billingCalls),
  orders: callDock('orders', ordersCalls),
  qr: callDock('qr', qrCalls),
});

/** What other docks may ask. */
export const paymentsOffer = answerCalls(paymentsCalls)({
  readPaid: {
    staff: 'any_role',
    async answer({ tx, session, callDock }, { billId }) {
      const billing = callDock('billing', billingCalls);
      const group = await groupOf({ billing }, billId).catch((err: unknown) => {
        if (err instanceof Refused) return undefined;
        throw err;
      });
      if (group?.bill === undefined) return { ok: false, refusal: { reason: 'not_found' } };
      const { paidPaise, payments } = await moneyOf(tx, session, group.id);
      const owedPaise = owedOn(group.bill);
      const counted = payments.filter((p) => p.reversal === null);
      return {
        ok: true,
        value: {
          owedPaise,
          paidPaise,
          isPaid: !group.bill.isVoid && paidPaise >= owedPaise,
          methods: [...new Set(counted.map((p) => p.method))],
        },
      };
    },
  },
  isTakingPayments: {
    staff: 'any_role',
    // The base refuses for this dock when it is not on.
    answer: async () => ({ ok: true, value: { taking: true } }),
  },
  readAccount: {
    staff: 'payments.collect',
    async answer({ tx, session, callDock }, { billId }) {
      const billing = callDock('billing', billingCalls);
      const { id, bill } = await groupOf({ billing }, billId);
      if (bill === undefined) return { ok: false, refusal: { reason: 'not_found' } };
      return { ok: true, value: await readAccount({ tx, session }, { id, bill }) };
    },
  },
  putOnAccount: {
    staff: 'payments.record',
    answer: (context, input) => putOnAccount(workOf(context, input.changeId), new Date(), input),
  },
  takeOffAccount: {
    staff: 'payments.record',
    answer: (context, input) => takeOffAccount(workOf(context, input.changeId), new Date(), input),
  },
  recordCash: {
    staff: 'payments.record',
    async answer({ tx, session, caller }, { changeId, amountPaise, way, undoes }) {
      const person = caller.kind === 'staff' ? caller.principal : undefined;
      const row = {
        ...{ tenantId: session.tenantId, id: changeId, at: new Date() },
        amountPaise: way === 'in' ? amountPaise : -amountPaise,
        staffId: person?.kind === 'staff' ? person.staffId : null,
        deviceId: person?.kind === 'staff' ? person.device.id : null,
      };
      if (undoes === undefined) await tx.insert(t.otherCash).values(row);
      else await undoOtherCash(tx, session, { ...row, undoesId: undoes });
      return { ok: true, value: {} };
    },
  },
  sumMoves: {
    staff: 'payments.record',
    answer: async ({ tx, session }, { from, to, deviceIds, staffIds }) => ({
      ok: true,
      value: {
        rows: await sumMoves(tx, session, {
          from: new Date(from),
          to: new Date(to),
          deviceIds,
          staffIds,
        }),
      },
    }),
  },
  listCash: {
    // Shifts tells a waiter how much cash they have on them, and nothing about others.
    staff: 'payments.collect',
    answer: async ({ tx, session }, input) => ({
      ok: true,
      value: { moves: await listCash(tx, session, input) },
    }),
  },
  listUnpaid: {
    staff: 'payments.record',
    answer: async ({ tx, session }, { limit }) => ({
      ok: true,
      value: await listUnpaid(tx, session, limit),
    }),
  },
  sumDays: {
    staff: 'reports.view',
    answer: async ({ tx, session }, days) => ({
      ok: true,
      value: { rows: await sumDays(tx, session, days) },
    }),
  },
});
