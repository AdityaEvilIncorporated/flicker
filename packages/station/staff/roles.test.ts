import { expect, test } from 'vitest';
import { AppError } from '../src/errors';
import { assertPinNotEasy } from './pin';
import { APPROVABLE, can, canManageRole, roleAt, ROLE_PERMISSIONS, STAFF_ROLES } from './roles';

test('each role has the rights in the spec and no others', () => {
  const rights = (role: (typeof STAFF_ROLES)[number]) => [...ROLE_PERMISSIONS[role]].sort();
  expect(rights('kitchen')).toEqual([
    'deliveries.pack',
    'kitchen.status',
    'kitchen.tickets',
    'stock.count',
    'stock.mark',
  ]);
  expect(rights('waiter')).toEqual([
    'calls.answer',
    'deliveries.carry',
    'deliveries.pack',
    'orders.take',
    'payments.collect',
    'stock.mark',
    'tables.serve',
    'waitlist.keep',
  ]);
  expect(rights('cashier')).toEqual([
    'bills.issue',
    'customers.phone',
    'customers.use',
    'deliveries.carry',
    'deliveries.manage',
    'deliveries.pack',
    'orders.past',
    'orders.take',
    'payments.collect',
    'payments.record',
    'shifts.manage',
    'waitlist.keep',
  ]);
  for (const right of [
    'menu.manage',
    'stock.manage',
    'accounts.manage',
    'tables.manage',
    'staff.manage',
    'reports.view',
    'customers.delete',
    ...APPROVABLE,
  ] as const) {
    expect(STAFF_ROLES.filter((role) => can(role, right))).toEqual(['owner', 'manager']);
  }
  expect(STAFF_ROLES.filter((role) => can(role, 'subscription.manage'))).toEqual(['owner']);
  expect(STAFF_ROLES.filter((role) => can(role, 'outlets.manage'))).toEqual(['owner']);
  expect(rights('owner')).toHaveLength(rights('manager').length + 2);
});

test('a manager of one outlet has the rights of a manager, except over what all outlets share', () => {
  const [all, one] = [ROLE_PERMISSIONS.manager, ROLE_PERMISSIONS.outlet_manager];
  expect([...all].filter((right) => !one.has(right)).sort()).toEqual([
    'customers.delete',
    'docks.manage',
    'menu.manage',
    'stock.list',
  ]);
  expect([...one].filter((right) => !all.has(right))).toEqual([]);
  expect(roleAt({ role: 'manager', outletId: 'x' })).toBe('outlet_manager');
  expect(roleAt({ role: 'manager', outletId: null })).toBe('manager');
  expect(roleAt({ role: 'cashier', outletId: 'x' })).toBe('cashier');
  expect(canManageRole('outlet_manager', 'cashier')).toBe(true);
  expect(canManageRole('outlet_manager', 'manager')).toBe(false);
});

test('only an owner can make managers and owners', () => {
  const managedBy = (actor: (typeof STAFF_ROLES)[number]) =>
    STAFF_ROLES.filter((target) => canManageRole(actor, target));
  expect(managedBy('owner')).toEqual([...STAFF_ROLES]);
  expect(managedBy('manager')).toEqual(['cashier', 'waiter', 'kitchen']);
  for (const role of ['cashier', 'waiter', 'kitchen'] as const) expect(managedBy(role)).toEqual([]);
});

test('PINs that are guessed first are refused', () => {
  for (const pin of ['0000', '7777', '1234', '6789', '4321']) {
    expect(() => assertPinNotEasy(pin), pin).toThrow(AppError);
  }
  for (const pin of ['1235', '2580', '1212', '8901', '1357']) {
    expect(() => assertPinNotEasy(pin), pin).not.toThrow();
  }
});
