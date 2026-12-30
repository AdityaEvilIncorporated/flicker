import { useServer } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Loading } from '@flicker/ui';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Page } from '../base/parts';
import { useAfterYes } from '../pay/data';
import { AGREEMENT_PATH, askTitle, type Agreement } from './data';

// Most days nothing is asked, so it is not in the first load.
const OfferForm = lazy(() => import('./OfferForm').then((m) => ({ default: m.OfferForm })));

/** Which offers were put off. Until the page is loaded again they wait as a row on Home. */
const later = new Set<string>();

/**
 * What the owner has to agree to, instead of the page they opened. Nobody works before the first yes.
 * Later, a new price can be put off, and so can new texts until they start. Staff never see this.
 */
export function AgreementGate({
  active,
  home,
  onAgreed,
  children,
}: {
  /** Not for staff, in Settings, or while the request still waits. */
  active: boolean;
  /** Only Home gives way to what can be put off, so that no work is interrupted. */
  home: boolean;
  onAgreed: () => void;
  children: ReactNode;
}) {
  // An approval that comes while the owner fills something in: the question goes on top, so that
  // what they typed is still there after the yes. Closing it leaves the page.
  const [onTop, setOnTop] = useState(!active);
  const [covered, setCovered] = useState(false);
  const replaced = active && covered && !onTop;
  return (
    <>
      {!replaced && children}
      {active && (
        <Ask
          home={home}
          {...(onTop ? { onClose: () => setOnTop(false) } : {})}
          onCover={setCovered}
          onAgreed={onAgreed}
        />
      )}
    </>
  );
}

function Ask({
  home,
  onClose,
  onCover,
  onAgreed,
}: {
  home: boolean;
  onClose?: () => void;
  onCover: (covered: boolean) => void;
  onAgreed: () => void;
}) {
  const { data, reload } = useServer<Agreement>(AGREEMENT_PATH);
  const [, setPutOff] = useState(0);
  const offer = data?.offer;
  const next = useAfterYes(offer);
  const mustAgree = data?.mustAgree === true;
  const key = offer && JSON.stringify([offer.seen, offer.seenSetup, offer.versions]);
  const shown = key != null && (mustAgree || (home && !later.has(key)));
  useEffect(() => {
    onCover(shown);
    return () => onCover(false);
  }, [onCover, shown]);

  // It may have been answered in another tab.
  const again = useCallback(() => reload({ background: true }), [reload]);
  useEffect(() => {
    if (!shown) return undefined;
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [shown, again]);

  if (!shown || !offer) return null;
  const form = (
    <Suspense fallback={<Loading />}>
      <OfferForm
        offer={offer}
        submit={next.submit}
        onChanged={reload}
        onAgreed={() => {
          reload();
          onAgreed();
          // Never away from another page that they opened, or from what they were typing. `home` does
          // not say: before the yes, a feature's page is none yet.
          const atHome = /^(#\/?)?$/.test(window.location.hash);
          if (atHome && onClose === undefined && next.hash !== undefined) {
            window.location.hash = next.hash;
          }
        }}
      />
    </Suspense>
  );
  if (onClose !== undefined) {
    return (
      <Dialog open title={askTitle(offer)} onClose={onClose}>
        {form}
      </Dialog>
    );
  }
  return (
    <Page back={null}>
      <h2 className="text-headline">{askTitle(offer)}</h2>
      {form}
      {!mustAgree && (
        <Button
          look="secondary"
          block
          onClick={() => {
            later.add(key);
            setPutOff((n) => n + 1);
          }}
        >
          Not now
        </Button>
      )}
    </Page>
  );
}
