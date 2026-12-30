import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Empty } from '@flicker/ui';
import { Header, useOnline } from '../floor/common';
import { FLOOR_HREF, FLOOR_PATH } from '../floor/model';
import { OldNote, Waiting } from './common';
import type { Problem } from './model';
import { ProblemList } from './ProblemList';

export default function IssuesScreen({ canFinish }: ScreenProps) {
  const { data, error, reload } = useServer<{ issues: Problem[] }>(`${FLOOR_PATH}/issues`, {
    live: true,
  });
  const online = useOnline();
  if (!data) return <Waiting what="the problems" error={error} reload={reload} />;
  return (
    <div className="flex flex-col gap-3">
      <Header back={FLOOR_HREF} title="Table problems" />
      <OldNote error={error} />
      {data.issues.length === 0 ? (
        <Empty title="No open problems">A problem reported at a table shows here.</Empty>
      ) : (
        <ProblemList
          problems={data.issues}
          mayClose={canFinish && online}
          reload={() => reload({ background: true })}
        />
      )}
    </div>
  );
}
