import { useServer } from '@flicker/dock-sdk/ui';
import { OPEN_PATH, type Deliveries } from './model';

/** Beside "Deliveries" on the home screen. */
export default function Now() {
  const { data } = useServer<Deliveries>(OPEN_PATH, { live: true, liveEveryMs: 5_000 });
  const here = data?.deliveries.filter((one) => one.stage !== 'sent').length ?? 0;
  return here === 0 ? null : `${here} here`;
}
