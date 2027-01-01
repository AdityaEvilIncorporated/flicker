import {
  canFinish,
  DockLiveScope,
  dockNotice,
  lazyOnce,
  type DockSwitch,
  type Entry,
  type Role,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Boundary, Loading, LoadingShapeProvider } from '@flicker/ui';
import { Info } from 'lucide-react';
import { Suspense } from 'react';

/** One dock screen, with the reason above it when the dock takes no new work. */
export function DockPage({
  entry,
  rest,
  switches,
  role,
  closed = false,
}: {
  entry: Entry;
  rest: string;
  switches: readonly DockSwitch[];
  role: Role;
  /** It shows an outlet that is closed: everything stays readable, and nothing is added. */
  closed?: boolean;
}) {
  const Screen = lazyOnce<ScreenProps>(entry.screen.load);
  const notice = closed
    ? 'This outlet is closed. You can still look at its past records.'
    : dockNotice(entry.dock, switches, role);
  const { shape } = entry.screen;

  return (
    <div className="flex flex-col gap-4">
      {notice && (
        <p
          role="status"
          className="flex gap-2 rounded bg-secondary-container p-4 text-on-secondary-container"
        >
          <Info aria-hidden className="size-5 shrink-0" />
          {notice}
        </p>
      )}
      <Boundary key={entry.href} home="#/" safe="Your saved work is safe.">
        <LoadingShapeProvider value={shape && (rest === '' || shape === 'menu') ? shape : 'rows'}>
          <Suspense fallback={<Loading />}>
            <DockLiveScope dockId={entry.dock.dockId}>
              <Screen
                canChange={entry.dock.state === 'on' && !closed}
                canFinish={canFinish(entry.dock) && !closed}
                rest={rest}
              />
            </DockLiveScope>
          </Suspense>
        </LoadingShapeProvider>
      </Boundary>
    </div>
  );
}
