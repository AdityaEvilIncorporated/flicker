import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords } from '@flicker/dock-sdk/counter/words';
import { ChevronRight } from 'lucide-react';
import { ROW, ROWS, type StreakView } from '../model';
import { Streak } from '../Streak';
import { spendText } from '../words';
import { Page, ShowCode, wasScratched } from './parts';

interface Guest {
  readonly restaurant: string;
  readonly prizes: readonly { readonly name: string; readonly lastDay: string }[];
  readonly cards: readonly {
    readonly code: string;
    readonly prize: string | null;
    readonly lastDay: string;
  }[];
  readonly streak: StreakView | null;
  readonly invite: {
    readonly code: string;
    readonly forGuest: string;
    readonly forFriend: string;
    readonly minSpendPaise: number | null;
  } | null;
}

/** `guest/<restaurant's code>/<guest's code>`: kept by the guest, and scanned by staff. */
export default function GuestScreen({ rest }: ScreenProps) {
  return (
    <Page<Guest> key={rest} rest={rest} kind="guests">
      {(guest, code, place) => <Mine guest={guest} code={code} place={place} />}
    </Page>
  );
}

function Mine({ guest, code, place }: { guest: Guest; code: string; place: string }) {
  const { streak, invite } = guest;
  const cardHref = (card: string) => `#/d/games/card/${place}/${card}`;
  const unscratched = guest.cards.filter((c) => !wasScratched(c.code));
  const prizes = [
    ...guest.cards
      .filter((c) => c.prize !== null && wasScratched(c.code))
      .map((c) => ({ name: c.prize ?? '', lastDay: c.lastDay })),
    ...guest.prizes,
  ];
  const address = (page: string, which: string) =>
    `${window.location.href.split('#')[0]}#/d/games/${page}/${place}/${which}`;
  return (
    <>
      {unscratched.length > 0 && (
        <ul aria-label="Cards to scratch" className={ROWS}>
          {unscratched.map((card) => (
            <li key={card.code}>
              <a href={cardHref(card.code)} className={`${ROW} justify-between`}>
                <span className="text-label-lg">You have a card to scratch</span>
                <ChevronRight aria-hidden className="size-5 shrink-0" />
              </a>
            </li>
          ))}
        </ul>
      )}
      <section aria-labelledby="prizes" className="flex flex-col gap-2">
        <h2 id="prizes" className="text-title">
          Your prizes
        </h2>
        {prizes.length === 0 ? (
          <p className="text-on-surface-variant">None to collect now.</p>
        ) : (
          <ul className={ROWS}>
            {prizes.map((prize, i) => (
              <li key={i} className="flex flex-col px-4 py-3">
                <span className="figure break-words text-heading">{prize.name}</span>
                <span className="text-on-surface-variant">
                  Collect it by {dayInWords(prize.lastDay)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {streak && (
        <section aria-label="Your streak" className="panel flex flex-col gap-3 p-4">
          <Streak streak={streak} />
          <p className="text-on-surface-variant">
            {streak.times} in a row bring you: {streak.prize}
          </p>
        </section>
      )}
      <ShowCode code={code} label="Your code">
        Show this at the counter when you pay, and to collect a prize.
      </ShowCode>
      {invite && (
        <section aria-labelledby="friend" className="panel flex flex-col gap-3 p-4">
          <h2 id="friend" className="text-title">
            Bring a friend
          </h2>
          <p>
            A friend who has never been here gets: {invite.forFriend}. Once they have paid, you get:{' '}
            {invite.forGuest}. {spendText(invite.minSpendPaise)}
          </p>
          <a
            href={`https://wa.me/?text=${encodeURIComponent(
              `Come and eat at ${guest.restaurant}. Show this at the counter and you get: ${invite.forFriend}. ${address('invite', invite.code)}`,
            )}`}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-touch items-center justify-center rounded bg-primary px-4 text-label-lg text-on-primary"
          >
            Invite on WhatsApp
          </a>
        </section>
      )}
    </>
  );
}
