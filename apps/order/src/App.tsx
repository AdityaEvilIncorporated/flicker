import {
  Contain,
  findDinerScreen,
  lazyOnce,
  type DinerUi,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Empty, ErrorState, Loading } from '@flicker/ui';
import { Suspense, useSyncExternalStore } from 'react';
import { dinerUis } from './docks';

function onHashChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

/**
 * `openDocks` is what the restaurant behind the scanned code has switched on. Public codes do not
 * exist yet (T-035), so it is empty until they do.
 */
export function App({
  uis = dinerUis,
  openDocks = [],
}: {
  uis?: readonly DinerUi[];
  openDocks?: readonly string[];
}) {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  const found = findDinerScreen(uis, openDocks, hash);
  const Screen = found && lazyOnce<ScreenProps>(found.screen.load);

  return (
    <main className="mx-auto min-h-dvh w-full max-w-lg p-4">
      {found && Screen ? (
        <Contain
          key={hash}
          fallback={<ErrorState title="Could not open this page">Reload to try again.</ErrorState>}
        >
          <Suspense fallback={<Loading />}>
            <Screen canChange rest={found.rest} />
          </Suspense>
        </Contain>
      ) : (
        <Empty title="Scan the code">Scan the code at your table or counter to begin.</Empty>
      )}
    </main>
  );
}
