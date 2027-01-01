import { useServer } from '@flicker/dock-sdk/ui';
import { ITEMS_PATH, type Items } from './model';

/** Beside "Stock" on the home screen. */
export default function Now() {
  const { data } = useServer<Items>(ITEMS_PATH, { live: true, liveEveryMs: 10_000 });
  const low = data?.items.filter((one) => one.isLow).length ?? 0;
  return low === 0 ? null : `${low} low`;
}
