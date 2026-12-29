import {
  callServer,
  connectLive,
  createLiveFeed,
  keepConnected,
  LiveProvider,
  ServerError,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { Ordering } from './Ordering';

interface Place {
  readonly name: string | null;
  readonly kind: 'table' | 'room' | 'outdoor';
  readonly restaurantName: string;
  /** The restaurant takes orders from its tables on WhatsApp instead of here. */
  readonly whatsapp?: boolean;
}

type Opened =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly place: Place; readonly visitId: string }
  | { readonly state: 'gone' | 'off' | 'busy' | 'failed' };

/** What the menu says about ordering on WhatsApp. It is asked by address: no dock imports another. */
interface WhatsappOrders {
  readonly whatsapp: string | null;
  readonly orders?: { readonly table: boolean };
}

/** The menu page of this table, where the order is written for WhatsApp. */
const whatsappPage = (code: string, table: string) =>
  `#/d/menu/view/${encodeURIComponent(code)}/t/${encodeURIComponent(table)}`;

const problemOf = (error: unknown): 'gone' | 'off' | 'busy' | 'failed' => {
  if (!(error instanceof ServerError)) return 'failed';
  if (error.status === 404) return 'gone';
  if (error.status === 403) return 'off';
  return error.status === 429 ? 'busy' : 'failed';
};

/** A table's, room's or spot's printed code. What follows `view/` in the address is the code. */
export default function QrScreen({ rest }: ScreenProps) {
  return <Visit key={rest} code={rest} />;
}

function Visit({ code }: { code: string }) {
  const [opened, setOpened] = useState<Opened>({ state: 'loading' });
  const [ended, setEnded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [feed] = useState(() => createLiveFeed());
  const onEnded = useCallback(() => setEnded(true), []);

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const signal = stop.signal;
        const place = await callServer<Place>(
          `/api/public/${encodeURIComponent(code)}/docks/qr/place`,
          { signal, quiet: true },
        );
        // Without a number on the menu there is nowhere to send, so the order is taken here.
        let onWhatsapp = false;
        if (place.whatsapp) {
          const menu = await callServer<WhatsappOrders>(
            `/api/public/${encodeURIComponent(code)}/docks/menu`,
            { signal, quiet: true },
          );
          onWhatsapp = menu.whatsapp !== null && menu.orders?.table === true;
        }
        if (onWhatsapp && place.name !== null) {
          window.location.replace(whatsappPage(code, place.name));
          return;
        }
        // Opens a visit, or carries on with the one this phone has here.
        const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
          method: 'POST',
          body: { code },
          signal,
          quiet: true,
        });
        // A table of the Tables dock is named only inside a visit.
        if (onWhatsapp) {
          const { cart } = await callServer<{ cart: { placeName: string | null } }>(
            `/api/visits/${encodeURIComponent(visitId)}/docks/qr/cart`,
            { signal, quiet: true },
          );
          if (cart.placeName !== null) {
            window.location.replace(whatsappPage(code, cart.placeName));
            return;
          }
        }
        document.title = place.restaurantName;
        setOpened({ state: 'ready', place, visitId });
      } catch (error) {
        if (!stop.signal.aborted) setOpened({ state: problemOf(error) });
      }
    })();
    return () => stop.abort();
  }, [code, attempt]);

  const visitId = opened.state === 'ready' ? opened.visitId : undefined;
  useEffect(() => {
    if (visitId === undefined) return;
    const live = connectLive({
      url: `/api/visits/${encodeURIComponent(visitId)}/live`,
      onReload: () => feed.emitReload(),
      onChange: (notices) => feed.emitChange(notices),
      onSignedOut: onEnded,
    });
    const release = keepConnected(live);
    return () => {
      release();
      live.close();
    };
  }, [visitId, feed, onEnded]);

  if (ended) {
    return (
      <Empty
        title="This visit has ended"
        action={
          <a
            href={`#/d/menu/view/${encodeURIComponent(code)}`}
            className="inline-flex min-h-touch items-center justify-center rounded border border-outline px-4 text-label-lg"
          >
            See the menu
          </a>
        }
      >
        To order again, scan the code on your table.
      </Empty>
    );
  }
  switch (opened.state) {
    case 'loading':
      return <Loading />;
    case 'gone':
      return <Empty title="This code does not work">Ask your waiter for help.</Empty>;
    case 'off':
      return (
        <Empty title="Ordering from here is not available">Please order with your waiter.</Empty>
      );
    case 'busy':
    case 'failed':
      return (
        <ErrorState
          title="Could not open the menu"
          action={
            <Button
              onClick={() => {
                setOpened({ state: 'loading' });
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          }
        >
          {opened.state === 'busy'
            ? 'Too many tries just now. Wait a minute.'
            : 'Check your internet, or order with your waiter.'}
        </ErrorState>
      );
    case 'ready':
      return (
        <LiveProvider value={feed}>
          <Ordering
            visitId={opened.visitId}
            restaurant={opened.place.restaurantName}
            placeName={opened.place.name}
            onEnded={onEnded}
          />
        </LiveProvider>
      );
  }
}
