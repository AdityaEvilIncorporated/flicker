import type { OrderStage } from '@flicker/schemas';
import { expect, test } from 'vitest';
import { needsWaiter, notServed, owes, tileState, type Facts, type LiveOrder } from '../api/rules';

const NOW = new Date('2026-12-28T12:00:00Z');
const AFTER = { callMinutes: 2, issueMinutes: 5 };
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const facts = (changes: Partial<Facts> = {}): Facts => ({
  seated: true,
  bill: 'none',
  billKept: false,
  paidBefore: false,
  orders: [],
  waitingOrders: 0,
  calls: [],
  issues: [],
  ...changes,
});
const order = (stage: OrderStage, markedPaid = false, totalPaise = 10_000): LiveOrder => ({
  orderId: stage,
  stage,
  markedPaid,
  totalPaise,
});
const call = (
  minutes: number,
  reason: 'water' | 'bill' = 'water',
  takenByStaffId: string | null = null,
) => ({ reason, openedAt: ago(minutes), takenByStaffId });
const state = (changes: Partial<Facts>) => tileState(facts(changes), NOW, AFTER);

test('each state comes from what happened', () => {
  expect(state({ seated: false })).toBe('free');
  expect(state({})).toBe('seated');
  expect(state({ orders: [order('accepted')] })).toBe('seated');
  expect(state({ orders: [order('preparing')] })).toBe('seated');
  expect(state({ waitingOrders: 1 })).toBe('new_order');
  expect(state({ orders: [order('waiting')] })).toBe('new_order');
  expect(state({ orders: [order('ready')] })).toBe('ready');
  expect(state({ orders: [order('served')] })).toBe('bill_due');
  expect(state({ paidBefore: true })).toBe('paid');
  expect(state({ calls: [call(2)] })).toBe('overdue');
  expect(state({ issues: [{ reportedAt: ago(5) }] })).toBe('overdue');
});

test('alone, the marks by hand decide', () => {
  expect(state({ bill: 'due' })).toBe('bill_due');
  expect(state({ bill: 'paid' })).toBe('paid');
});

test('when several apply: overdue, ready, new order, bill due, paid, seated', () => {
  const all = { bill: 'due' as const, orders: [order('ready'), order('served')], waitingOrders: 1 };
  expect(state({ ...all, calls: [call(9)] })).toBe('overdue');
  expect(state(all)).toBe('ready');
  expect(state({ ...all, orders: [order('served')] })).toBe('new_order');
  expect(state({ ...all, orders: [order('served')], waitingOrders: 0 })).toBe('bill_due');
});

test('a call turns red only while nobody has taken it, and only after a while', () => {
  expect(state({ calls: [call(1.9)] })).toBe('seated');
  expect(state({ calls: [call(30, 'water', 'someone')] })).toBe('seated');
  expect(needsWaiter('seated', facts({ calls: [call(0)] }))).toBe(true);
  expect(needsWaiter('seated', facts({ calls: [call(0, 'water', 'someone')] }))).toBe(false);
  expect(state({ calls: [call(0, 'bill')] })).toBe('bill_due');
});

test('a bill is due once everything is served, or earlier if they ask', () => {
  const orders = [order('served'), order('preparing')];
  expect(state({ orders })).toBe('seated');
  expect(state({ orders, bill: 'due' })).toBe('bill_due');
  // An order after they paid: not "Paid" any more.
  expect(state({ orders: [order('accepted')], paidBefore: true, bill: 'paid' })).toBe('seated');
  expect(state({ orders: [order('preparing', true)], paidBefore: true })).toBe('seated');
  expect(state({ paidBefore: true, bill: 'due' })).toBe('paid');
});

test('only accepted and unpaid orders are owed', () => {
  const mix = [order('draft'), order('waiting'), order('cancelled'), order('ready', true)];
  expect(owes(facts({ orders: mix }))).toBeNull();
  expect(owes(facts({ orders: [...mix, order('accepted'), order('served', false, 50)] }))).toEqual({
    paise: 10_050,
  });
  expect(owes(facts({ orders: [order('served', false, 0)] }))).toBeNull();
  expect(owes(facts({ bill: 'due' }))).toEqual({ paise: null });
  const paidByOthers = { bill: 'due' as const, paidBefore: true };
  expect(owes(facts(paidByOthers))).toBeNull();
  expect(owes(facts({ ...paidByOthers, billKept: true, orders: mix }))).toEqual({ paise: null });
  expect(notServed(mix)).toHaveLength(1);
});

test('a free table shows what a diner asked for before anyone was seated', () => {
  expect(state({ seated: false, waitingOrders: 1 })).toBe('new_order');
  expect(state({ seated: false, calls: [call(5)] })).toBe('overdue');
});
