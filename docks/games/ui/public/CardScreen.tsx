import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords } from '@flicker/dock-sdk/counter/words';
import { Button } from '@flicker/ui';
import { useState } from 'react';
import { Foil } from './Foil';
import { keepScratched, Page, ShowCode, wasScratched } from './parts';

interface Card {
  readonly restaurant: string;
  readonly prize: {
    readonly name: string;
    readonly lastDay: string;
    readonly state: 'open' | 'given' | 'gone' | 'ended';
  } | null;
  readonly chances: readonly {
    readonly name: string;
    readonly chance: number;
    readonly left: boolean;
  }[];
}

/** `card/<restaurant's code>/<card's code>`: scanned from the till, and shown there for the prize. */
export default function CardScreen({ rest }: ScreenProps) {
  return (
    <Page<Card> key={rest} rest={rest} kind="cards">
      {(card, code) => <Scratch card={card} code={code} />}
    </Page>
  );
}

function Scratch({ card, code }: { card: Card; code: string }) {
  const { prize, chances } = card;
  const [open, setOpen] = useState(
    () => wasScratched(code) || (prize !== null && prize.state !== 'open'),
  );
  const show = () => {
    keepScratched(code);
    setOpen(true);
  };
  return (
    <>
      <div className="panel relative flex min-h-52 flex-col items-center justify-center gap-2 p-6 text-center">
        <div aria-hidden={!open} className="flex flex-col gap-2">
          {prize === null ? (
            <>
              <p className="figure text-headline">No prize this time</p>
              <p className="text-on-surface-variant">The next bill may bring another card.</p>
            </>
          ) : (
            <>
              <p>You won</p>
              <p className="figure break-words text-display">{prize.name}</p>
            </>
          )}
        </div>
        {!open && <Foil onOpen={show} />}
      </div>
      {!open && (
        <Button look="secondary" onClick={show}>
          Show it without scratching
        </Button>
      )}
      <div role="status" className="empty:hidden">
        {open && prize !== null && prize.state !== 'open' && (
          <p>
            {prize.state === 'given'
              ? 'You have had this prize. Enjoy it.'
              : prize.state === 'ended'
                ? `The last day for it was ${dayInWords(prize.lastDay)}.`
                : 'The bill of this card was cancelled, so the prize does not count.'}
          </p>
        )}
        {open && (
          <span className="sr-only">{prize === null ? 'No prize' : `You won ${prize.name}`}</span>
        )}
      </div>
      {open && prize?.state === 'open' && (
        <ShowCode code={code} label="Your card’s code">
          Show this at the counter by {dayInWords(prize.lastDay)}. Keep this page, or take a picture
          of it.
        </ShowCode>
      )}
      <section aria-labelledby="chances" className="flex flex-col gap-2">
        <h2 id="chances" className="text-label-lg">
          What can be won
        </h2>
        <ul className="flex flex-col gap-1">
          {chances.map((c, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="min-w-0 break-words">{c.name}</span>
              <span className="shrink-0 text-on-surface-variant">
                {c.left ? `${c.chance.toLocaleString('en-IN')} in 1,000 cards` : 'All won'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
