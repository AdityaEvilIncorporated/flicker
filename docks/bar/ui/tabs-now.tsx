import { useServer } from '@flicker/dock-sdk/ui';
import { NOW_PATH, type Now } from './model';

/** Beside "Bar tabs" on the home screen. */
export default function TabsNow() {
  const { data } = useServer<Now>(NOW_PATH, { live: true, liveEveryMs: 10_000 });
  return data === undefined || data.tabs.length === 0 ? null : `${data.tabs.length} open`;
}
