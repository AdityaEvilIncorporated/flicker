import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords } from '@flicker/dock-sdk/counter/words';
import { spendText } from '../words';
import { Page, ShowCode } from './parts';

interface Invite {
  readonly restaurant: string;
  readonly offer: {
    readonly prize: string;
    readonly minSpendPaise: number | null;
    readonly lastDay: string | null;
  } | null;
}

/** `invite/<restaurant's code>/<code>`: what a friend opens, and staff scan when they have paid. */
export default function InviteScreen({ rest }: ScreenProps) {
  return (
    <Page<Invite> key={rest} rest={rest} kind="invites">
      {({ offer }, code) =>
        offer === null ? (
          <p>This invitation has ended. You are welcome all the same.</p>
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <p>A friend invites you. With your first bill here you get</p>
              <p className="figure break-words text-display">{offer.prize}</p>
              <p className="text-on-surface-variant">
                {spendText(offer.minSpendPaise)}
                {offer.lastDay !== null && ` Until ${dayInWords(offer.lastDay)}.`}
              </p>
            </section>
            <ShowCode code={code} label="Your invitation">
              Show this at the counter when you pay.
            </ShowCode>
          </>
        )
      }
    </Page>
  );
}
