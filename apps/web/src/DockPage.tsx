import {
  canFinish,
  Contain,
  DockLiveScope,
  dockNotice,
  lazyOnce,
  type DockSwitch,
  type Entry,
  type Role,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { Info } from 'lucide-react';
import { Suspense } from 'react';

/** One dock screen, with the reason above it when the dock takes no new work. */
export function DockPage({
  entry,
  rest,
  switches,
  role,
}: {
  entry: Entry;
  rest: string;
  switches: readonly DockSwitch[];
  role: Role;
}) {
  const Screen = lazyOnce<ScreenProps>(entry.screen.load);
  const notice = dockNotice(entry.dock, switches, role);
  const failed = (
    <ErrorState
      title="Could not open this screen"
      action={<Button onClick={() => window.location.reload()}>Try again</Button>}
    >
      Check the internet connection.
    </ErrorState>
  );

  return (
    <div className="flex flex-col gap-4">
      {notice && (
        <p
          role="status"
          className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container"
        >
          <Info aria-hidden className="size-5 shrink-0" />
          {notice}
        </p>
      )}
      <Contain key={entry.href} fallback={failed}>
        <Suspense fallback={<Loading />}>
          <DockLiveScope dockId={entry.dock.dockId}>
            <Screen
              canChange={entry.dock.state === 'on'}
              canFinish={canFinish(entry.dock)}
              rest={rest}
            />
          </DockLiveScope>
        </Suspense>
      </Contain>
    </div>
  );
}
