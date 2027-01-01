import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords, rupees } from '@flicker/dock-sdk/counter/words';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { Arrive, isCalm, Stamps, themeClass, type Theme } from '../look';
import { newsOf, type News, type Seen } from '../news';
import { AddToWallet } from './AddToWallet';
import { Won } from './Won';

interface Answer {
  readonly restaurant: string;
  /** The card can be added to Google Wallet. */
  readonly wallet: boolean;
  readonly card: {
    readonly active: boolean;
    readonly stamps: number;
    readonly stampsNeeded: number;
    readonly reward: string;
    readonly theme: Theme;
    readonly minSpendPaise: number | null;
    readonly rewards: readonly { readonly words: string; readonly lastDay: string | null }[];
  };
}

/** `card/<restaurant's code>/<card's code>`: kept by the guest, and scanned by staff. */
export default function CardScreen({ rest }: ScreenProps) {
  const [place = '', card = ''] = rest.split('/');
  const path = `/api/public/${encodeURIComponent(place)}/docks/punch-card/cards/${encodeURIComponent(card)}`;
  return <Card key={path} path={path} />;
}

/** At the counter the guest holds this page while staff stamp, so it looks often, but not for long. */
const LOOK_MS = 5_000;
const LOOK_FOR_MS = 3 * 60_000;

const keyOf = (path: string) => `flicker.card ${path}`;
function seenBefore(path: string): Seen | undefined {
  try {
    const kept = window.localStorage.getItem(keyOf(path));
    return kept === null ? undefined : ((JSON.parse(kept) as Seen | null) ?? undefined);
  } catch {
    return undefined;
  }
}

interface Scene extends Seen, News {
  /** The filled card is still turning over. */
  readonly playing: boolean;
}

/** What is new on the card since this phone last saw it, also while the page is open. */
function useScene(path: string, card: Answer['card'] | undefined) {
  const [before] = useState(() => seenBefore(path));
  const [scene, setScene] = useState<Scene>();
  const stamps = card?.stamps;
  const rewards = card?.rewards.length;
  if (
    card !== undefined &&
    stamps !== undefined &&
    rewards !== undefined &&
    (scene?.stamps !== stamps || scene.rewards !== rewards)
  ) {
    const now = { stamps, rewards };
    const news = newsOf(scene ?? before, now, card.stampsNeeded);
    setScene({ ...now, ...news, playing: news.filledFrom !== undefined && !isCalm() });
  }
  useEffect(() => {
    if (stamps === undefined) return;
    try {
      window.localStorage.setItem(keyOf(path), JSON.stringify({ stamps, rewards }));
    } catch {
      // Without it, all stamps land each time.
    }
  }, [path, stamps, rewards]);
  return { scene, rest: () => setScene((s) => s && { ...s, playing: false }) };
}

function Card({ path }: { path: string }) {
  const { data, error, reload } = useServer<Answer>(path);
  const { scene, rest } = useScene(path, data?.card);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  useEffect(() => {
    let since = Date.now();
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    // Back from another app, or the phone was locked: there may be a stamp more.
    const back = () => {
      since = Date.now();
      look();
    };
    const often = setInterval(() => Date.now() - since < LOOK_FOR_MS && look(), LOOK_MS);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(often);
      document.removeEventListener('visibilitychange', back);
    };
  }, [reload]);

  if (error?.status === 404)
    return <Empty title="This card is not here">Ask at the counter.</Empty>;
  if (!data || !scene) {
    return error ? (
      <ErrorState
        title="Could not load your card"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  const { restaurant, card } = data;
  const left = Math.max(card.stampsNeeded - card.stamps, 0);
  const { from, won, filledFrom, playing } = scene;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 overflow-x-clip">
      <h1 className="break-words text-title">{restaurant}</h1>
      {card.rewards.map((reward, i) => {
        const until = (
          <p>
            Show this at the counter
            {reward.lastDay === null ? '' : ` by ${dayInWords(reward.lastDay)}`}
          </p>
        );
        if (i > 0 || !won)
          return (
            <div key={i} className="panel p-4">
              <p className="text-heading">{reward.words}</p>
              <div className="text-on-surface-variant">{until}</div>
            </div>
          );
        const words = (
          <>
            <p>You have earned</p>
            <p className="figure break-words text-display">{reward.words}</p>
            {until}
          </>
        );
        return filledFrom === undefined ? (
          <Arrive key="won">
            <div className={`${themeClass(card.theme)} flex flex-col gap-2 py-5`}>{words}</div>
          </Arrive>
        ) : (
          <Won
            key="won"
            from={filledFrom}
            needed={card.stampsNeeded}
            name={restaurant}
            theme={card.theme}
            playing={playing}
            onDone={rest}
          >
            {words}
          </Won>
        );
      })}
      <section
        aria-label="Your card"
        className={`${themeClass(card.theme)} flex flex-col gap-4 py-5 ${playing ? 'invisible' : ''}`}
      >
        <p className="text-heading">
          {card.stamps} of {card.stampsNeeded} stamps
        </p>
        <Stamps
          stamps={card.stamps}
          needed={card.stampsNeeded}
          from={playing ? card.stamps : from}
          name={restaurant}
          playful
        />
        <p>{left === 0 ? 'Card full' : `${left} more: ${card.reward}`}</p>
      </section>
      <p className="text-on-surface-variant">
        {!card.active
          ? 'No new stamps are given now.'
          : card.minSpendPaise === null
            ? 'One stamp for each bill.'
            : `One stamp for each bill of ${rupees(card.minSpendPaise)} or more.`}{' '}
        Show this code at the counter.
      </p>
      <QrDisplay value={window.location.href} label="Code of your card" />
      {data.wallet && <AddToWallet path={path} />}
    </div>
  );
}
