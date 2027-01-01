import {
  connectLive,
  Contain,
  createLiveFeed,
  DockLiveScope,
  keepConnected,
  lazyOnce,
  LiveProvider,
  screenHref,
  type DockUi,
  type LockedProps,
} from '@flicker/dock-sdk/ui';
import { AppShell, Button, Loading, Sheet } from '@flicker/ui';
import { LockOpen } from 'lucide-react';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { AtPin } from './AtPin';
import { PinScreen } from './base/PinScreen';
import { setResume } from './base/resume';
import type { PinChoices } from './base/sign-in';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';

/** Someone walked off in the middle of a PIN: the board is what everyone else needs to see. */
const ASKING_MS = 60_000;

export type LockedUi = DockUi & { locked: NonNullable<DockUi['locked']> };

/** A device marked as a kitchen screen, locked: the board stays, and each change asks for a PIN. */
export function LockedScreen({
  ui,
  choices,
  reload,
  onGone,
}: {
  ui: LockedUi;
  choices: PinChoices;
  reload: (background?: boolean) => Promise<void>;
  onGone: (gone: boolean) => void;
}) {
  const [asking, setAsking] = useState<{ wish: unknown }>();
  const [feed] = useState(createLiveFeed);
  const ask = useCallback((wish?: unknown) => setAsking({ wish }), []);
  const gone = useCallback(() => onGone(true), [onGone]);
  const close = () => {
    setResume(undefined);
    setAsking(undefined);
  };

  useEffect(() => {
    const live = connectLive({
      url: `/api/locked/live/${ui.id}`,
      onReload: feed.emitReload,
      onChange: (notices) => {
        // The dock may have been switched off, or on again.
        if (notices.some((n) => n.kind === 'switches')) feed.emitReload();
        feed.emitChange(notices);
      },
      onSignedOut: () => {
        void reload(true);
        // A suspended restaurant is refused only here and on the board, which then goes.
        feed.emitReload();
      },
    });
    const release = keepConnected(live);
    return () => {
      release();
      live.close();
    };
  }, [ui.id, feed, reload]);

  useEffect(() => {
    if (!asking) return;
    let timer = 0;
    const again = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setResume(undefined);
        setAsking(undefined);
      }, ASKING_MS);
    };
    again();
    window.addEventListener('pointerdown', again, true);
    window.addEventListener('keydown', again, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', again, true);
      window.removeEventListener('keydown', again, true);
    };
  }, [asking]);

  const signedIn = async () => {
    setResume({ dockId: ui.id, href: screenHref(ui.id, ui.locked.path), wish: asking?.wish });
    await reload();
  };
  const Board = lazyOnce<LockedProps>(ui.locked.load);
  const names = <PinScreen choices={choices} onSignedIn={signedIn} direct />;

  return (
    <AppShell
      title={choices.device ?? 'Kitchen'}
      status={
        <div className="flex shrink-0 items-center gap-2">
          <SyncBadge />
          <Button
            look="secondary"
            icon={<LockOpen aria-hidden className="size-5" />}
            onClick={() => ask()}
          >
            Unlock
          </Button>
        </div>
      }
    >
      <OfflineWarnings />
      <AtPin onBoard />
      <LiveProvider value={feed}>
        <Contain fallback={names}>
          <Suspense fallback={<Loading shape="tickets" />}>
            <DockLiveScope dockId={ui.id}>
              <Board place={choices.place} ask={ask} gone={gone} />
            </DockLiveScope>
          </Suspense>
        </Contain>
      </LiveProvider>
      <Sheet open={asking !== undefined} onClose={close} title="Enter your PIN">
        <div>{names}</div>
      </Sheet>
    </AppShell>
  );
}
