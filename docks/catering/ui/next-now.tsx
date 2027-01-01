import { useServer } from '@flicker/dock-sdk/ui';
import { PATH, type Sheets } from './model';
import { shortDay } from './words';

/** Beside "Catering sheets" on the home screen: the next event. */
export default function NextNow() {
  const { data } = useServer<Sheets>(`${PATH}/sheets`, { live: true, liveEveryMs: 10_000 });
  const next = data?.sheets[0];
  if (data === undefined || next === undefined) return null;
  return next.day === data.today ? 'Today' : shortDay(next.day);
}
