export interface Feature {
  /** The dock's id: the same in its folder, its manifest and the switches. */
  readonly dockId: string;
  /** D01 is 1. Never used again for something else. */
  readonly number: number;
  readonly name: string;
  /** Works only together with these (D-013). */
  readonly needs?: readonly string[];
}

/** Everything that is or will be sold, in the order of the plan. */
export const FEATURES: readonly Feature[] = [
  { number: 1, dockId: 'menu', name: 'Menu' },
  { number: 2, dockId: 'orders', name: 'Orders' },
  { number: 3, dockId: 'billing', name: 'Billing and GST' },
  { number: 4, dockId: 'payments', name: 'Payments', needs: ['billing'] },
  { number: 5, dockId: 'tables', name: 'Tables' },
  { number: 6, dockId: 'kitchen', name: 'Kitchen' },
  { number: 7, dockId: 'printing', name: 'Printing' },
  { number: 8, dockId: 'qr', name: 'QR ordering', needs: ['menu'] },
  { number: 9, dockId: 'shifts', name: 'Shifts and cash' },
  { number: 10, dockId: 'stock', name: 'Stock and recipes' },
  { number: 11, dockId: 'accounts', name: 'Accounts' },
  { number: 12, dockId: 'staff', name: 'Staff' },
  { number: 13, dockId: 'reports', name: 'Reports' },
  { number: 14, dockId: 'outlets', name: 'Multi-outlet' },
  { number: 15, dockId: 'punch-card', name: 'Punch card' },
  { number: 16, dockId: 'rewards', name: 'Rewards' },
  { number: 17, dockId: 'follow-ups', name: 'Follow-ups' },
  { number: 18, dockId: 'games', name: 'Games' },
  { number: 19, dockId: 'delivery', name: 'Delivery' },
  { number: 20, dockId: 'bar', name: 'Bar' },
  { number: 21, dockId: 'meal-plans', name: 'Meal plans' },
  { number: 22, dockId: 'catering', name: 'Catering' },
];

/** What must be there too when `dockId` is. */
export function featuresNeededBy(dockId: string): readonly string[] {
  return FEATURES.find((f) => f.dockId === dockId)?.needs ?? [];
}
