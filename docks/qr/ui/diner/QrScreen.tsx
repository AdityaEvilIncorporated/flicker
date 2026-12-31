import {
  callServer,
  connectLive,
  createLiveFeed,
  keepConnected,
  LiveProvider,
  ServerError,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  Button,
  Empty,
  ErrorState,
  Loading,
  useLook,
  FullPage,
  NoInternet,
  ServerDown,
} from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  askLook,
  tablePage,
  takesWhatsapp,
  underway,
  type Cart,
  type Look,
  type Order,
} from './data';
import { Ordering } from './Ordering';

interface Place {
  readonly name: string | null;
  readonly kind: 'table' | 'room' | 'outdoor';
  readonly restaurantName: string;
  /** The restaurant takes orders from its tables on WhatsApp instead of here. */
  readonly whatsapp?: boolean;
  /** Nothing new can be ordered here. What this phone's table ordered before goes on. */
  readonly readOnly?: boolean;
}

type Opened =
  | { readonly state: 'loading' }
  | {
      readonly state: 'ready';
      readonly place: Place;
      readonly visitId: string;
      readonly look: Look;
    }
  | { readonly state: ReturnType<typeof problemOf> };

const problemOf = (error: unknown): 'gone' | 'off' | 'busy' | 'down' | 'offline' | 'failed' => {
  if (!(error instanceof ServerError)) return 'failed';
  if (error.status === 404) return 'gone';
  if (error.status === 403) return 'off';
  if (error.status === 0) return 'offline';
  if (error.status >= 500) return 'down';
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
  // The page's data is asked for once the live connection is up, not before and again after.
  const [listening, setListening] = useState(false);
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
        const onWhatsapp = place.whatsapp === true && (await takesWhatsapp(code, signal));
        const looking = askLook(code, signal);
        // Opens a visit, or carries on with the one this phone has here.
        const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
          method: 'POST',
          body: { code },
          signal,
          quiet: true,
        });
        if (place.readOnly === true) {
          const { orders } = await callServer<{ orders: readonly Order[] }>(
            `/api/visits/${encodeURIComponent(visitId)}/docks/qr/orders`,
            { signal, quiet: true },
          );
          if (orders.length === 0) {
            setOpened({ state: 'off' });
            return;
          }
        }
        if (onWhatsapp) {
          const base = `/api/visits/${encodeURIComponent(visitId)}/docks/qr`;
          const [{ cart }, { orders }] = await Promise.all([
            callServer<{ cart: Cart }>(`${base}/cart`, { signal, quiet: true }),
            callServer<{ orders: readonly Order[] }>(`${base}/orders`, { signal, quiet: true }),
          ]);
          // A table of the Tables dock is named only inside a visit.
          const name = place.name ?? cart.placeName;
          // A meal begun here stays here, or it could be sent a second time on WhatsApp.
          if (name !== null && cart.items.length === 0 && !orders.some(underway)) {
            window.location.replace(tablePage(code, name));
            return;
          }
        }
        document.title = place.restaurantName;
        setOpened({ state: 'ready', place, visitId, look: await looking });
      } catch (error) {
        if (!stop.signal.aborted) setOpened({ state: problemOf(error) });
      }
    })();
    return () => stop.abort();
  }, [code, attempt]);

  const visitId = opened.state === 'ready' ? opened.visitId : undefined;
  useLook(opened.state === 'ready' && !ended ? opened.look.theme : undefined);
  useEffect(() => {
    if (visitId === undefined) return;
    const live = connectLive({
      url: `/api/visits/${encodeURIComponent(visitId)}/live`,
      onReload: () => {
        feed.emitReload();
        setListening(true);
      },
      onChange: (notices) => feed.emitChange(notices),
      onSignedOut: onEnded,
    });
    const release = keepConnected(live);
    // Without a connection the page still works, only slower to change.
    const giveUp = setTimeout(() => setListening(true), 3000);
    return () => {
      clearTimeout(giveUp);
      release();
      live.close();
    };
  }, [visitId, feed, onEnded]);

  const again = () => {
    setOpened({ state: 'loading' });
    setAttempt((n) => n + 1);
  };

  if (ended) {
    return (
      <FullPage
        picture="laid"
        title="This visit has ended"
        action={
          <a
            href={
              opened.state === 'ready' && opened.place.name !== null
                ? tablePage(code, opened.place.name)
                : `#/d/menu/view/${encodeURIComponent(code)}`
            }
            className="inline-flex min-h-touch items-center justify-center rounded bg-primary px-5 text-label-lg text-on-primary"
          >
            See the menu
          </a>
        }
      >
        To order again, scan the code on your table.
      </FullPage>
    );
  }
  switch (opened.state) {
    case 'loading':
      return <Loading shape="menu" />;
    case 'gone':
      return <Empty title="This code does not work">Ask your waiter for help.</Empty>;
    case 'off':
      return (
        <Empty title="Ordering from here is not available">Please order with your waiter.</Empty>
      );
    case 'down':
      // Not "closed": a guest would think that the restaurant is.
      return (
        <ServerDown title="Back in a few minutes" onCheck={again}>
          Until then, order with your waiter.
        </ServerDown>
      );
    case 'offline':
      return (
        <NoInternet onRetry={again}>
          Check the Wi-Fi or mobile data, or order with your waiter.
        </NoInternet>
      );
    case 'busy':
    case 'failed':
      return (
        <ErrorState
          title="Could not open the menu"
          action={<Button onClick={again}>Try again</Button>}
        >
          {opened.state === 'busy'
            ? 'Too many tries just now. Wait a minute.'
            : 'Check your internet, or order with your waiter.'}
        </ErrorState>
      );
    case 'ready':
      if (!listening) return <Loading shape="menu" />;
      return (
        <LiveProvider value={feed}>
          <Ordering
            code={code}
            look={opened.look}
            visitId={opened.visitId}
            restaurant={opened.place.restaurantName}
            placeName={opened.place.name}
            onEnded={onEnded}
          />
        </LiveProvider>
      );
  }
}
