/** When an alert spreads, counted from the moment of the call by the server's clock. */
export const WAITERS_AFTER_MS = 30_000;
export const MANAGER_AFTER_MS = 2 * 60_000;
/** A waiting order is brought up again this often. */
export const REMIND_EVERY_MS = 2 * 60_000;
/** A call that was taken and never marked done stops standing in the way of a new one. */
export const TAKEN_HOLDS_MS = 2 * 60_000;
/** A call from a table without a party, this old, was left by someone else. */
export const UNSEATED_HOLDS_MS = 2 * 3_600_000;

export const ALERTS = ['handler', 'waiters', 'manager'] as const;
export type AlertLevel = 0 | 1 | 2;

/** With nobody who looked after them last, all waiters hear at once. */
export function alertLevelAt(
  call: { readonly openedAt: Date; readonly handlerStaffId: string | null },
  now: Date,
): AlertLevel {
  const age = now.getTime() - call.openedAt.getTime();
  if (age >= MANAGER_AFTER_MS) return 2;
  if (age >= WAITERS_AFTER_MS || call.handlerStaffId === null) return 1;
  return 0;
}
