import { DinerSlot, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords, rupees } from '@flicker/dock-sdk/counter/words';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { Arrive, Dots, themeClass, type Theme } from '../look';

interface Answer {
  readonly restaurant: string;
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
  return <Card key={path} path={path} place={place} />;
}

/** What this phone saw last, to show what is new since. */
function useNews(path: string, now: Answer['card'] | undefined) {
  const [before] = useState<{ stamps: number; rewards: number } | undefined>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(`flicker.card ${path}`) ?? 'null') ?? undefined;
    } catch {
      return undefined;
    }
  });
  useEffect(() => {
    if (!now) return;
    try {
      const seen = { stamps: now.stamps, rewards: now.rewards.length };
      window.localStorage.setItem(`flicker.card ${path}`, JSON.stringify(seen));
    } catch {
      // Without it nothing moves.
    }
  }, [path, now]);
  return {
    stamp: before !== undefined && now !== undefined && now.stamps > before.stamps,
    reward: before !== undefined && now !== undefined && now.rewards.length > before.rewards,
  };
}

function Card({ path, place }: { path: string; place: string }) {
  const { data, error, reload } = useServer<Answer>(path);
  const news = useNews(path, data?.card);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  // Back from another app, or the phone was locked: there may be a stamp more.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);

  if (error?.status === 404)
    return <Empty title="This card is not here">Ask at the counter.</Empty>;
  if (!data) {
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
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <h1 className="break-words text-title">{restaurant}</h1>
      <section
        aria-label="Your card"
        className={`${themeClass(card.theme)} flex flex-col gap-4 py-5`}
      >
        <p className="text-heading">
          {card.stamps} of {card.stampsNeeded} stamps
        </p>
        <Dots stamps={card.stamps} needed={card.stampsNeeded} landed={news.stamp} />
        <p>{left === 0 ? 'Card full' : `${left} more: ${card.reward}`}</p>
      </section>
      {card.rewards.map((reward, i) => {
        const words = (
          <div className="panel p-4">
            <p className="text-heading">{reward.words}</p>
            <p className="text-on-surface-variant">
              Show this at the counter
              {reward.lastDay === null ? '' : ` by ${dayInWords(reward.lastDay)}`}
            </p>
          </div>
        );
        return i === 0 && news.reward ? (
          <Arrive key={i}>{words}</Arrive>
        ) : (
          <div key={i}>{words}</div>
        );
      })}
      <p className="text-on-surface-variant">
        {!card.active
          ? 'No new stamps are given now.'
          : card.minSpendPaise === null
            ? 'One stamp for each bill.'
            : `One stamp for each bill of ${rupees(card.minSpendPaise)} or more.`}{' '}
        Show this code at the counter.
      </p>
      <QrDisplay value={window.location.href} label="Code of your card" />
      <DinerSlot name="guest.messages" context={{ code: place }} />
    </div>
  );
}
