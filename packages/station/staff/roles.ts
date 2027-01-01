import type { data } from '@flicker/db';

export type StaffRole = data.StaffRole;
export const STAFF_ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;

// customers.use: find and add customers and record their yes or no to messages, without seeing a
// number. Also reservations and pre-orders, which are lists of customers. customers.phone: see a
// number, and correct a name or number. waitlist.keep: only who waits at the door now.
// meals.correct: a second meal at one time of day, a meal taken back, or a meal plan ended early.
// stock.count: count what is in the store room and say what was thrown away, without prices.
// orders.past: finished orders, which together are the day's sales.
// deliveries.pack: what goes in, without customers or money. deliveries.carry: the runs given to them,
// with address and phone until they end. deliveries.manage: the whole log, and riders' cash.
const KITCHEN = [
  'kitchen.tickets',
  'kitchen.status',
  'stock.mark',
  'stock.count',
  'deliveries.pack',
] as const;
const WAITER = [
  'orders.take',
  'tables.serve',
  'calls.answer',
  'payments.collect',
  'waitlist.keep',
  'stock.mark',
  'deliveries.pack',
  'deliveries.carry',
] as const;
const CASHIER = [
  'orders.take',
  'orders.past',
  'bills.issue',
  'payments.collect',
  'payments.record',
  'shifts.manage',
  'waitlist.keep',
  'customers.use',
  'customers.phone',
  'deliveries.pack',
  'deliveries.carry',
  'deliveries.manage',
] as const;

/** What a manager's PIN can approve for someone who may not do it alone. */
export const APPROVABLE = [
  'orders.cancel_accepted',
  'prices.override',
  'discounts.give',
  'bills.void',
  'payments.reverse',
  'tables.close_unpaid',
  'cash.adjust',
  'stamps.take_back',
  'credit.over_limit',
  'meals.correct',
] as const;
export type ApprovalAction = (typeof APPROVABLE)[number];

const MANAGER = [
  ...KITCHEN,
  ...WAITER,
  ...CASHIER,
  ...APPROVABLE,
  'menu.manage',
  'stock.manage',
  'tables.manage',
  'staff.manage',
  'devices.manage',
  'docks.manage',
  'reports.view',
  'accounts.manage',
  'customers.delete',
] as const;
const OWNER = [...MANAGER, 'subscription.manage'] as const;

export type Permission = (typeof OWNER)[number];

/** Rights by role, from specs/B00-base.md. */
export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, ReadonlySet<Permission>>> = {
  owner: new Set(OWNER),
  manager: new Set(MANAGER),
  cashier: new Set(CASHIER),
  waiter: new Set(WAITER),
  kitchen: new Set(KITCHEN),
};

export function can(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

/** Owners manage everyone. Managers manage only the roles below them, so none can promote itself. */
export function canManageRole(actor: StaffRole, target: StaffRole): boolean {
  if (actor === 'owner') return true;
  return actor === 'manager' && target !== 'owner' && target !== 'manager';
}
