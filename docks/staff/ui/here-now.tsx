import { useServer } from '@flicker/dock-sdk/ui';
import type { Here } from './HereScreen';
import { STAFF_PATH } from './model';

/** Beside "Who is here" on the home screen. */
export default function Now() {
  const { data } = useServer<Here>(`${STAFF_PATH}/here`, { live: true, liveEveryMs: 5_000 });
  if (!data) return null;
  const { here, late } = data;
  return `${here.length === 0 ? 'Nobody' : here.length}${late.length > 0 ? `, ${late.length} late` : ''}`;
}
