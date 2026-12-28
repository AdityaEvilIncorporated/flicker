import { AppShell, Button, Empty, ErrorState, Loading, ToastProvider } from '@flicker/ui';
import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react';
import { dockUis } from './docks';
import { useSession } from './session';
import { Splash } from './Splash';
import { Staff } from './Staff';

// Every component on one page, with made-up data. Loaded only when asked for.
const Gallery = lazy(() => import('./Gallery'));

function onHashChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

export function App() {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  return (
    <ToastProvider>
      {hash.startsWith('#gallery') ? (
        <Suspense fallback={<Loading />}>
          <Gallery />
        </Suspense>
      ) : (
        <SignedIn hash={hash} />
      )}
    </ToastProvider>
  );
}

function SignedIn({ hash }: { hash: string }) {
  const { session, reload } = useSession();

  // The next person starts at their own place, not on the last one's screen.
  useEffect(() => {
    if (session.kind === 'signed_out' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [session.kind]);

  if (session.kind === 'loading') return <Splash />;
  if (session.kind === 'ready') {
    return (
      <Staff
        key={session.person.id}
        uis={dockUis}
        person={session.person}
        switches={session.switches}
        hash={hash}
      />
    );
  }

  const again = <Button onClick={() => void reload()}>Try again</Button>;
  return (
    <AppShell title="Staff">
      {session.kind === 'signed_out' ? (
        <Empty title="Not signed in" action={again}>
          The sign-in screen is not built yet.
        </Empty>
      ) : (
        <ErrorState title={session.offline ? 'No connection' : 'Could not load'} action={again}>
          {session.offline
            ? 'Check the internet connection, then try again.'
            : 'Something went wrong. Try again in a moment.'}
        </ErrorState>
      )}
    </AppShell>
  );
}
