import {
  DinerDocksProvider,
  DockLiveScope,
  findDinerScreen,
  lazyOnce,
  LiveProvider,
  parseHref,
  type DinerUi,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Boundary, FullPage, Loading } from '@flicker/ui';
import { Suspense, useSyncExternalStore } from 'react';
import { dinerUis } from './docks';
import { useVisitLive } from './visit-live';

/** Set in `vite.config.mjs`. Empty in a build that does not know the public site. */
declare const SITE_URL: string;

function onHashChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

/**
 * `openDocks` is what the restaurant behind the scanned code has switched on, when known. When `visitId` is
 * given, the phone holds one visit-bound live connection and ends it immediately when the visit
 * ends.
 */
export function App({
  uis = dinerUis,
  openDocks,
  visitId,
  onVisitEnded,
}: {
  uis?: readonly DinerUi[];
  openDocks?: readonly string[];
  visitId?: string;
  onVisitEnded?: () => void;
}) {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  const { feed, ended } = useVisitLive(visitId, onVisitEnded);
  // A printed address names its dock. Without a list of what is open, the screen is shown and the
  // server, which checks every request, says if the dock is off. It saves each diner one request.
  const named = parseHref(hash)?.dockId;
  const found = findDinerScreen(uis, openDocks ?? (named ? [named] : []), hash);
  const Screen = found && lazyOnce<ScreenProps>(found.screen.load);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col p-4">
      {ended ? (
        <FullPage picture="laid" title="This visit has ended">
          To order again, scan the code on your table.
        </FullPage>
      ) : found && Screen ? (
        <LiveProvider value={feed}>
          <Boundary key={`${visitId ?? 'public'}:${hash}`}>
            <Suspense fallback={<Loading shape="menu" />}>
              <DockLiveScope dockId={found.dockId}>
                <DinerDocksProvider value={uis}>
                  <Screen canChange canFinish rest={found.rest} />
                </DinerDocksProvider>
              </DockLiveScope>
            </Suspense>
          </Boundary>
        </LiveProvider>
      ) : (
        <FullPage picture="scan" title="Scan the code on your table">
          Open your camera and point it at the code. The menu opens here.
        </FullPage>
      )}
      {SITE_URL && (
        // The room below it is for the bar that some screens keep at the bottom of the phone.
        <footer className="mt-auto flex justify-center pt-4 [main:has(.fixed.bottom-0)_&]:pb-20">
          <a
            className="flex min-h-touch items-center px-3 text-caption text-on-surface-variant underline"
            href={`${SITE_URL}/privacy`}
            target="_blank"
            rel="noreferrer"
          >
            Privacy
          </a>
        </footer>
      )}
    </main>
  );
}
