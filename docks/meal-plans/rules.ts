/** What counts, without a database. Used by the server and by the screens, so nothing here imports either. */

export const TIMES = ['breakfast', 'lunch', 'dinner'] as const;
export type Time = (typeof TIMES)[number];
export const PAID = ['cash', 'upi', 'card', 'bank'] as const;
export type Paid = (typeof PAID)[number];
export const END_REASONS = ['guest_asked', 'moved_away', 'sold_by_mistake', 'other'] as const;
export type EndReason = (typeof END_REASONS)[number];
export const BACK_REASONS = ['mistake', 'wrong_guest', 'not_eaten'] as const;
export type BackReason = (typeof BACK_REASONS)[number];

/** A plan ends soon with so many days to go, or so few meals. */
export const SOON_DAYS = 3;
export const SOON_MEALS = 3;
/** So long after its end a plan is still in the list of those to renew. */
export const LATELY_DAYS = 7;
/** A plan can begin later, such as when the one before it ends. */
export const AHEAD_DAYS = 60;

/** Days in India, as `YYYY-MM-DD`. Texts of this form sort by time. */
export function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

export type State = 'ended' | 'used_up' | 'paused' | 'over' | 'waiting' | 'running';

export interface Counted {
  readonly ended: boolean;
  readonly left: number;
  readonly paused: boolean;
  readonly firstDay: string;
  /** With the days that were paused, up to today. */
  readonly lastDay: string;
}

export function stateOf(pass: Counted, today: string): State {
  if (pass.ended) return 'ended';
  if (pass.left <= 0) return 'used_up';
  if (pass.paused) return 'paused';
  if (pass.lastDay < today) return 'over';
  return pass.firstDay > today ? 'waiting' : 'running';
}

/** Why no meal can be had now, the most helpful first. */
const WHY = ['wrong_time', 'paused', 'waiting', 'used_up', 'over', 'ended'] as const;
export type WhyNot = (typeof WHY)[number] | 'no_plan';

/** The plan a meal comes from: of those that fit, the one that ends first. Or why there is none. */
export function choosePass<P extends Counted & { readonly times: readonly Time[] }>(
  passes: readonly P[],
  time: Time,
  today: string,
): P | WhyNot {
  const states = passes.map((pass) => {
    const state = stateOf(pass, today);
    return {
      pass,
      state: state === 'running' && !pass.times.includes(time) ? 'wrong_time' : state,
    };
  });
  const [first] = states
    .filter((one) => one.state === 'running')
    .map((one) => one.pass)
    .sort((a, b) => a.lastDay.localeCompare(b.lastDay) || a.firstDay.localeCompare(b.firstDay));
  return first ?? WHY.find((why) => states.some((one) => one.state === why)) ?? 'no_plan';
}

/** What the meals that are left cost, in whole rupees. Only a proposal: people decide. */
export const worthLeft = (pass: { pricePaise: number; meals: number; left: number }): number =>
  Math.floor((pass.pricePaise * Math.max(pass.left, 0)) / pass.meals / 100) * 100;

/** The meal that is likely being served at this hour in India. */
export function timeNow(now: Date): Time {
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return hour < 11 ? 'breakfast' : hour < 17 ? 'lunch' : 'dinner';
}
