import { DinerSlot, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { copyText } from '@flicker/dock-sdk/counter';
import { dayInWords, rupees } from '@flicker/dock-sdk/counter/words';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { ArrowLeft, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Arrive, Counted, Dealt, isCalm, Stamps, themeClass, type Theme } from '../look';
import { newsOf, type News, type Seen } from '../news';
import { Lean } from './Lean';
import { cameFrom, forgetCard, keepCard, pathOf, type Kept } from './mine';
import { Won } from './Won';

export interface Answer {
  readonly restaurant: string;
  /** The same for every code of this restaurant. */
  readonly mark: string;
  /** What is on, for the places of other docks on this page. */
  readonly docks: readonly string[];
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
  return <Card key={rest} place={place} card={card} />;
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
  /** Nobody has stamped it yet and this phone never saw it: it was started just now. */
  const fresh = before === undefined && card?.stamps === 0 && card.rewards.length === 0;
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
  return { scene, fresh, rest: () => setScene((s) => s && { ...s, playing: false }) };
}

function Card({ place, card: code }: Kept) {
  const path = pathOf({ place, card: code });
  const { data, error, reload } = useServer<Answer>(path);
  const { scene, fresh, rest } = useScene(path, data?.card);
  const [back] = useState(cameFrom);
  const [restaurantName, mark] = [data?.restaurant, data?.mark];
  useEffect(() => {
    if (restaurantName !== undefined) document.title = restaurantName;
    // From now on the page at this restaurant's tables shows it.
    if (mark !== undefined) keepCard(mark, { place, card: code });
  }, [restaurantName, mark, place, code]);
  const gone = error?.status === 404;
  useEffect(() => {
    if (gone) forgetCard(code);
  }, [gone, code]);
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

  if (gone) return <Empty title="This card is not here">Ask at the counter.</Empty>;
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
  const { restaurant, card, docks } = data;
  const left = Math.max(card.stampsNeeded - card.stamps, 0);
  const { from, won, filledFrom, playing } = scene;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 overflow-x-clip">
      <header className="flex items-center gap-2">
        {back !== undefined && (
          <a
            href={back}
            aria-label="Back to the menu"
            className="grid size-touch shrink-0 place-items-center rounded"
          >
            <ArrowLeft aria-hidden className="size-5" />
          </a>
        )}
        <h1 className="min-w-0 grow break-words text-title">{restaurant}</h1>
      </header>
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
          <Lean key="won">
            <Won
              from={filledFrom}
              needed={card.stampsNeeded}
              name={restaurant}
              theme={card.theme}
              playing={playing}
              onDone={rest}
            >
              {words}
            </Won>
          </Lean>
        );
      })}
      <Dealt fresh={fresh}>
        <Lean>
          <section
            aria-label="Your card"
            className={`${themeClass(card.theme)} flex flex-col gap-4 py-5 ${playing ? 'invisible' : ''}`}
          >
            <p className="text-heading">
              <Counted from={playing ? card.stamps : from} to={card.stamps} /> of{' '}
              {card.stampsNeeded} stamps
            </p>
            <Stamps
              stamps={card.stamps}
              needed={card.stampsNeeded}
              from={playing ? card.stamps : from}
              name={restaurant}
              fresh={fresh}
              playful
            />
            <p>
              {left === 0
                ? 'Card full'
                : left === 1
                  ? `Only one more: ${card.reward}`
                  : `${left} more: ${card.reward}`}
            </p>
          </section>
        </Lean>
      </Dealt>
      <p className="text-on-surface-variant">
        {!card.active
          ? 'No new stamps are given now.'
          : card.minSpendPaise === null
            ? 'One stamp for each bill.'
            : `One stamp for each bill of ${rupees(card.minSpendPaise)} or more.`}{' '}
        Show this code at the counter.
      </p>
      <QrDisplay value={window.location.href} label="Code of your card" />
      <SendOn restaurant={restaurant} />
      <DinerSlot name="guest.messages" context={{ code: place }} only={docks} />
    </div>
  );
}

/** The card is its address, so a guest finds it again wherever they sent that. */
function SendOn({ restaurant }: { restaurant: string }) {
  const [said, setSaid] = useState<string>();
  const send = async () => {
    const url = window.location.href;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: `My card at ${restaurant}`, url });
        return;
      } catch (error) {
        // They closed the phone's list themselves.
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    setSaid(
      (await copyText(url))
        ? 'Link copied. Paste it in a message to yourself.'
        : 'Could not copy. Keep this page open, or save it in your browser.',
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <Button
        look="secondary"
        block
        icon={<Send aria-hidden className="size-5" />}
        onClick={() => void send()}
      >
        Send it to yourself
      </Button>
      <p role="status" className="text-on-surface-variant">
        {said ??
          'So you find it again on any phone. At a table here, it is also on the page you scan.'}
      </p>
    </div>
  );
}
