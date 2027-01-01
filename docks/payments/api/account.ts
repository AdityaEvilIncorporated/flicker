import type { CallInput, paymentsCalls } from '@flicker/schemas';
import { tellScreens } from '@flicker/station/live';
import * as t from '../db/schema';
import { paymentsManifest } from '../manifest';
import { bringTogether, duePaise, lockGroupOf, moneyOf, owedOn, refresh, type Work } from './store';

/** What a customer pays later. Another dock knows who they are and asks for these changes. */

type Put = CallInput<typeof paymentsCalls.putOnAccount>;
type Off = CallInput<typeof paymentsCalls.takeOffAccount>;
const no = <const R extends object>(refusal: R) => ({ ok: false, refusal }) as const;

async function add(work: Work, at: Date, billId: string, amountPaise: number) {
  const group = await lockGroupOf(work, billId);
  await work.tx.insert(t.accounts).values({
    ...{ tenantId: work.session.tenantId, id: work.changeId, at, amountPaise },
    ...{ billId: group.bill?.billId ?? billId, groupId: group.id },
  });
  const money = await refresh(work, group);
  tellScreens(work.session, paymentsManifest, group.bill?.billId ?? billId);
  return {
    ok: true,
    value: { billId: group.bill?.billId ?? billId, duePaise: duePaise(group.bill, money) },
  } as const;
}

export async function putOnAccount(work: Work, at: Date, input: Put) {
  const { bill, id } = await lockGroupOf(work, input.billId);
  if (bill === undefined) return no({ reason: 'not_found' });
  if (bill.isVoid) return no({ reason: 'bill_void' });
  const due = duePaise(bill, await moneyOf(work.tx, work.session, id));
  if (input.duePaise !== due) return no({ reason: 'due_changed', duePaise: due });
  if (input.amountPaise > due) return no({ reason: 'more_than_due' });
  return add(work, at, input.billId, input.amountPaise);
}

export async function takeOffAccount(work: Work, at: Date, input: Off) {
  const group = await lockGroupOf(work, input.billId);
  if (group.bill === undefined) return no({ reason: 'not_found' });
  await bringTogether(work, input.billId, group);
  const { accountPaise } = await moneyOf(work.tx, work.session, group.id);
  if (input.amountPaise > accountPaise) return no({ reason: 'more_than_on_account' });
  return add(work, at, input.billId, -input.amountPaise);
}

export async function readAccount(
  work: Pick<Work, 'tx' | 'session'>,
  group: {
    readonly id: string;
    readonly bill: NonNullable<Awaited<ReturnType<typeof lockGroupOf>>['bill']>;
  },
) {
  const { id, bill } = group;
  const money = await moneyOf(work.tx, work.session, id);
  return {
    ...{ billId: bill.billId, number: bill.number, isVoid: bill.isVoid },
    ...{ duePaise: duePaise(bill, money), onAccountPaise: money.accountPaise },
    overPaise: Math.max(0, money.paidPaise - owedOn(bill)),
  };
}
