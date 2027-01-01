import { dayInWords } from '@flicker/dock-sdk/counter/words';
import type { State, Time } from '../rules';

/** What both the staff's and the guest's screens say. Small, because a guest's phone loads it. */

const TIME_NAMES: Record<Time, string> = {
  breakfast: 'breakfast',
  lunch: 'lunch',
  dinner: 'dinner',
};
export const timesText = (times: readonly Time[]): string => {
  const names = times.map((time) => TIME_NAMES[time]);
  const last = names.pop() ?? '';
  const text = names.length === 0 ? last : `${names.join(', ')} or ${last}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
};
export const mealsText = (n: number): string => (n === 1 ? '1 meal' : `${n} meals`);

export function untilText(pass: {
  readonly state: State;
  readonly firstDay: string;
  readonly lastDay: string;
}): string {
  switch (pass.state) {
    case 'paused':
      return 'Paused. The days wait too';
    case 'waiting':
      return `From ${dayInWords(pass.firstDay)} to ${dayInWords(pass.lastDay)}`;
    case 'running':
      return `Until ${dayInWords(pass.lastDay)}`;
    case 'over':
      return `Ended on ${dayInWords(pass.lastDay)}`;
    case 'used_up':
      return 'All meals used';
    default:
      return 'Ended early';
  }
}
