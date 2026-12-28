import { AppShell, Button, Empty, ErrorState, Loading, ToastProvider } from '@flicker/ui';
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { dockUis } from './docks';
import { useSession } from './session';
import { Splash } from './Splash';
import { Staff } from './Staff';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';

// Every component on one page, with made-up data. Loaded only when asked for.
const Gallery = lazy(() => import('./Gallery'));
const Signup = lazy(() => import('./signup/Signup'));
const QrTrial = lazy(() => import('./QrTrial'));

function onHashChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

export function App() {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  return (
    <ToastProvider>
      {hash.startsWith('#gallery') || hash.startsWith('#signup') ? (
        <Suspense fallback={<Loading />}>
          {hash.startsWith('#signup') ? (
            <Signup />
          ) : hash === '#gallery/qr' ? (
            <QrTrial />
          ) : (
            <Gallery />
          )}
        </Suspense>
      ) : (
        <SignedIn hash={hash} />
      )}
    </ToastProvider>
  );
}

function SignedIn({ hash }: { hash: string }) {
  const { session, reload } = useSession();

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
    <AppShell title="Staff" status={<SyncBadge />}>
      <OfflineWarnings />
      {session.kind === 'signed_out' ? (
        <Empty title="Not signed in" action={again}>
          The sign-in screen is not built yet.{' '}
          <a className="underline" href="#signup">
            New here, or waiting for approval?
          </a>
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
