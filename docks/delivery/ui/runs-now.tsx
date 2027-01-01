import { useServer } from '@flicker/dock-sdk/ui';
import { RUNS_PATH, type Runs } from './model';

/** Beside "My runs" on the home screen. */
export default function Now() {
  const { data } = useServer<Runs>(RUNS_PATH, { live: true, liveEveryMs: 5_000 });
  const count = data?.runs.length ?? 0;
  return count === 0 ? null : `${count} to deliver`;
}
