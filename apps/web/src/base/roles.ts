import type { Role } from '@flicker/dock-sdk/ui';

export const ROLE_NAMES: Record<Role, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen',
};

/** Only hides entries. The server checks every request by the same rules. */
export const manages = (role: Role) => role === 'owner' || role === 'manager';

/** Owners manage everyone, managers only the roles below them. */
export const canManageRole = (actor: Role, target: Role) =>
  actor === 'owner' || (actor === 'manager' && !manages(target));
