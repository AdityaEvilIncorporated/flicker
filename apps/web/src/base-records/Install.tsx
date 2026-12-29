import { Button } from '@flicker/ui';
import { CircleCheck, Smartphone } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { installOffer } from './install-offer';
import { CARD } from './parts';

const installed = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

export default function Install() {
  const offer = useSyncExternalStore(installOffer.subscribe, installOffer.get);
  if (installed()) {
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <CircleCheck aria-hidden className="size-12 text-primary" />
        <h2 className="text-heading">Already on the home screen</h2>
      </div>
    );
  }
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return (
    <>
      <span
        aria-hidden
        className="grid size-14 place-items-center rounded-md bg-primary-container text-on-primary-container"
      >
        <Smartphone className="size-7" />
      </span>
      <h2 className="text-heading">Add this app to the home screen</h2>
      <p className="text-on-surface-variant">It opens full screen, in one tap.</p>
      {offer ? (
        <Button block onClick={() => void installOffer.show()}>
          Install
        </Button>
      ) : (
        <ol className={`${CARD} list-decimal pl-8`}>
          {apple ? (
            <>
              <li>Open this page in Safari.</li>
              <li>Tap the Share button.</li>
              <li>Tap “Add to Home Screen”.</li>
            </>
          ) : (
            <>
              <li>Open the browser’s menu.</li>
              <li>Tap “Install app” or “Add to Home screen”.</li>
            </>
          )}
        </ol>
      )}
    </>
  );
}
