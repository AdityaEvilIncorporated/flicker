import { LiveProvider, notePage } from '@flicker/dock-sdk/ui';
import {
  AppShell,
  Button,
  Empty,
  ErrorState,
  Loading,
  ToastProvider,
  useToast,
  NoInternet,
  ServerDown,
} from '@flicker/ui';
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AtPin } from './AtPin';
import { useIdleLock } from './base/idle';
import { PinScreen } from './base/PinScreen';
import { BOARD_QUIET_MS, useQuietUpdates } from './base/updates';
import { flags } from './base/flags';
import { JOIN_HASH, keepScannedCode } from './base/scanned-code';
import { isHeld } from './base/hold';
import { dockUis } from './docks';
import { LockedScreen, type LockedUi } from './LockedScreen';
import { useSession } from './session';
import { Splash } from './Splash';
import { Staff } from './Staff';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';

// Every component on one page, with made-up data. Loaded only when asked for.
const Gallery = lazy(() => import('./Gallery'));
const EmailSignIn = lazy(() => import('./base/EmailSignIn'));
const JoinDevice = lazy(() => import('./base/JoinDevice'));
const Signup = lazy(() => import('./signup/Signup'));
const QrTrial = lazy(() => import('./QrTrial'));

/** The product's name, set when the app is built. */
declare const SITE_NAME: string;

const lockedUi = dockUis.find((ui): ui is LockedUi => ui.locked !== undefined);

keepScannedCode();
let shownHash = window.location.hash;
/** Stays the same while the screen is held, whatever the back button does to the address. */
const currentHash = () => (isHeld() ? shownHash : (shownHash = window.location.hash));

function onHashChange(changed: () => void) {
  const check = () => {
    keepScannedCode();
    if (isHeld()) {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', pathname + search + shownHash);
    }
    notePage();
    changed();
  };
  notePage();
  window.addEventListener('hashchange', check);
  return () => window.removeEventListener('hashchange', check);
}

export function App() {
  const hash = useSyncExternalStore(onHashChange, currentHash);
  return (
    <ToastProvider>
      {hash === JOIN_HASH ? (
        <Suspense fallback={<Loading />}>
          <JoinDevice name={SITE_NAME} />
        </Suspense>
      ) : hash.startsWith('#gallery') || hash.startsWith('#signup') ? (
        <Suspense fallback={<Loading />}>
          {hash.startsWith('#signup') ? (
            <Signup hash={hash} />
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
  const { session, reload, lock, liveFeed } = useSession();
  // Something is being typed on the locked screen, so this is not the moment for a new version.
  const [typing, setTyping] = useState(false);
  // Kitchen turned out to be switched off, so there is no board to show.
  const [noBoard, setNoBoard] = useState(false);
  const board = session.kind === 'pin' && session.lockedScreen === true && !noBoard && lockedUi;
  useQuietUpdates(
    (session.kind === 'pin' && !typing) || session.kind === 'removed',
    board ? BOARD_QUIET_MS : undefined,
  );
  const ready = session.kind === 'ready';
  useEffect(() => {
    if (ready) setNoBoard(false);
  }, [ready]);

  const toast = useToast();
  const preparing = session.kind === 'ready' ? session.person.preparing === true : undefined;
  const wasPreparing = useRef(preparing);
  useEffect(() => {
    if (wasPreparing.current === true && preparing === false) {
      toast('Your restaurant is approved. You can go on here.');
    }
    wasPreparing.current = preparing;
  }, [preparing, toast]);

  if (session.kind === 'loading') return <Splash />;
  if (session.kind === 'ready') {
    const staff = session.person.staffId !== undefined;
    return (
      <LiveProvider value={liveFeed}>
        {staff && <IdleLock minutes={session.idleMinutes} lock={lock} />}
        <Staff
          key={session.person.id}
          uis={dockUis}
          person={session.person}
          switches={session.switches}
          outlets={session.outlets}
          orderingOff={session.orderingOff}
          kitchenScreen={session.kitchenScreen}
          hash={hash}
          reload={reload}
          lock={lock}
        />
      </LiveProvider>
    );
  }

  if (board) {
    return <LockedScreen ui={board} choices={session} reload={reload} onGone={setNoBoard} />;
  }

  return (
    <AppShell
      title={
        session.kind === 'signed_out'
          ? SITE_NAME
          : ((session.kind === 'pin' ? session.device : undefined) ?? 'Staff')
      }
      mark={session.kind === 'signed_out'}
      status={session.kind === 'removed' ? undefined : <SyncBadge />}
    >
      <OfflineWarnings />
      {session.kind === 'pin' ? (
        <>
          {!session.offline && <AtPin />}
          <PinScreen choices={session} onSignedIn={reload} onBusy={setTyping} />
        </>
      ) : session.kind === 'signed_out' ? (
        <Suspense fallback={<Loading />}>
          <EmailSignIn onSignedIn={reload} offerSignup />
        </Suspense>
      ) : session.kind === 'removed' ? (
        <Empty
          title="This device was removed"
          action={
            <Button
              onClick={() => {
                // `offline.status().device` stays `removed` until reload or re-setup, so SyncBadge still flags it.
                flags.setDevice(false);
                flags.setUnheard(false);
                void reload();
              }}
            >
              Sign in by email
            </Button>
          }
        >
          Ask the owner to set it up again.
        </Empty>
      ) : session.why === 'server_down' ? (
        <ServerDown onCheck={() => void reload()}>
          Staff who are already signed in can go on working. Nothing they save is lost.
        </ServerDown>
      ) : session.why === 'no_answer' ? (
        <NoInternet title="No answer yet" onRetry={() => void reload()}>
          The connection is slow, or our server does not answer. Check the Wi-Fi or mobile data.
        </NoInternet>
      ) : session.why === 'no_internet' ? (
        <NoInternet onRetry={() => void reload()}>
          This device needs a connection the first time it opens. Check the Wi-Fi or mobile data.
        </NoInternet>
      ) : (
        <ErrorState
          title="Could not load"
          action={<Button onClick={() => void reload()}>Try again</Button>}
        >
          Something went wrong. Try again in a moment.
        </ErrorState>
      )}
    </AppShell>
  );
}

function IdleLock({ minutes, lock }: { minutes: number; lock: () => void }) {
  useIdleLock(minutes, lock);
  return null;
}
