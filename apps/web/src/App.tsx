import { AppShell, Empty, Loading, ToastProvider } from '@flicker/ui';
import { lazy, Suspense, useSyncExternalStore } from 'react';

// Every component on one page, with made-up data. Loaded only when asked for.
const Gallery = lazy(() => import('./Gallery'));

function onHashChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

/** Empty shell. Screens arrive with the docks. */
export function App() {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  return (
    <ToastProvider>
      {hash.startsWith('#gallery') ? (
        <Suspense fallback={<Loading />}>
          <Gallery />
        </Suspense>
      ) : (
        <AppShell title="Staff">
          <Empty title="Nothing here yet">Screens appear as features are switched on.</Empty>
        </AppShell>
      )}
    </ToastProvider>
  );
}
