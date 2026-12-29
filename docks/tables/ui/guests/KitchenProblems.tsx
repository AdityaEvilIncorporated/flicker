import { useServer } from '@flicker/dock-sdk/ui';
import { FLOOR_PATH } from '../floor/model';
import type { Problem } from './model';
import { ProblemList } from './ProblemList';

/** On the kitchen's screen, which is there only while Kitchen is on. Nothing when all is well. */
export default function KitchenProblems() {
  const { data, reload } = useServer<{ issues: Problem[] }>(`${FLOOR_PATH}/issues`, {
    live: true,
  });
  const here = data?.issues.filter((p) => p.here) ?? [];
  if (here.length === 0) return null;
  return <ProblemList problems={here} mayClose reload={() => reload({ background: true })} />;
}
