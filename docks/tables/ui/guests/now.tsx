import { useServer } from '@flicker/dock-sdk/ui';
import { useNow } from '../floor/common';
import { FLOOR_PATH } from '../floor/model';
import { dayOf, type Guests, type Problem } from './model';

// What the home screen says beside each screen. Nothing while it is not known.

export function WaitlistNow() {
  const { data } = useServer<Guests>(`${FLOOR_PATH}/guests`, { live: true });
  if (!data) return null;
  return data.waiting.length === 0 ? 'No one waiting' : `${data.waiting.length} waiting`;
}

export function BookingsNow() {
  const day = dayOf(useNow());
  const { data } = useServer<Guests>(`${FLOOR_PATH}/guests?day=${day}`, { live: true });
  if (!data) return null;
  const left = data.bookings.filter((b) => b.outcome === null).length;
  if (data.bookings.length === 0) return 'None today';
  return left === 0 ? 'No more today' : `${left} still to come`;
}

export function IssuesNow() {
  const { data } = useServer<{ issues: Problem[] }>(`${FLOOR_PATH}/issues`, { live: true });
  if (!data) return null;
  return data.issues.length === 0 ? 'None open' : `${data.issues.length} open`;
}
