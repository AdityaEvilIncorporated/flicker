import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { dayInWords, rupees } from '@flicker/dock-sdk/counter/words';
import { Button, Empty, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { useEffect } from 'react';
import { offText, pointsText, whenText, type OfferWords } from '../words';

interface Answer {
  readonly restaurant: string;
  readonly points: number;
  readonly creditPaise: number;
  readonly pointPaise: number;
  readonly earning: { readonly earnPaise: number } | null;
  readonly ending: { readonly points: number; readonly lastDay: string } | null;
  readonly level: string | null;
  readonly nextLevel: { readonly name: string; readonly points: number } | null;
  readonly offers: readonly (OfferWords & { readonly name: string })[];
}

/** `wallet/<restaurant's code>/<guest's code>`: kept by the guest, and scanned by staff. */
export default function WalletScreen({ rest }: ScreenProps) {
  const [place = '', guest = ''] = rest.split('/');
  const path = `/api/public/${encodeURIComponent(place)}/docks/rewards/guests/${encodeURIComponent(guest)}`;
  const { data, error, reload } = useServer<Answer>(path);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  // Back from another app, or the phone was locked: there may be more points.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);

  if (error?.status === 404) {
    return <Empty title="This page is not here">Ask at the counter.</Empty>;
  }
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load your points"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  const { points, creditPaise, ending, level, nextLevel, earning, offers } = data;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <h1 className="break-words text-title">{data.restaurant}</h1>
      <section aria-label="Your points" className="flex flex-col gap-1">
        <p className="text-display">{pointsText(points)}</p>
        {points > 0 && <p>Worth {rupees(points * data.pointPaise)} off your next bill.</p>}
        {ending && (
          <p className="text-on-surface-variant">
            Use {ending.points === points ? 'them' : pointsText(ending.points)} by{' '}
            {dayInWords(ending.lastDay)}.
          </p>
        )}
        {earning && (
          <p className="text-on-surface-variant">
            1 point for each {rupees(earning.earnPaise)} you spend.
          </p>
        )}
        {(level !== null || nextLevel !== null) && (
          <p className="text-on-surface-variant">
            {level !== null && `Your level is ${level}. `}
            {nextLevel !== null && `${pointsText(nextLevel.points)} more for ${nextLevel.name}.`}
          </p>
        )}
      </section>
      {creditPaise > 0 && (
        <section aria-label="Your prepaid credit" className="flex flex-col gap-1">
          <p className="text-title">{rupees(creditPaise)} of prepaid credit</p>
          <p className="text-on-surface-variant">Say that you want to pay with it.</p>
        </section>
      )}
      {offers.length > 0 && (
        <section aria-labelledby="offers" className="flex flex-col gap-2">
          <h2 id="offers" className="text-title">
            Offers now
          </h2>
          <ul className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
            {offers.map((offer, i) => {
              const when = whenText(offer);
              return (
                <li key={i} className="flex flex-col px-3 py-3">
                  <span className="break-words text-label-lg">{offer.name}</span>
                  <span>{offText(offer)}</span>
                  {(when !== undefined || offer.lastDay !== null) && (
                    <span className="text-on-surface-variant">
                      {when}
                      {offer.lastDay !== null &&
                        `${when === undefined ? 'Until' : ', until'} ${dayInWords(offer.lastDay)}`}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section aria-label="Your code" className="flex flex-col gap-2">
        <p>Show this code at the counter before the bill is made.</p>
        <QrDisplay value={window.location.href} label="Your code" />
      </section>
    </div>
  );
}
