import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, Checkbox } from '@flicker/ui';
import { Fragment, useState } from 'react';
import { rupees } from '../base-records/words';
import { errorText } from '../base/errors';
import { Failure, LIST } from '../base/parts';
import {
  AGREEMENT_HASH,
  AGREEMENT_PATH,
  capital,
  day,
  newSetup,
  notReady,
  setupText,
  TEXTS,
  type Offer,
} from './data';
import { FeatureList } from './FeatureList';
import { Parties } from './Parties';

/** The features, the total and the texts, and the one tick that says yes to all of it. */
export function OfferForm({
  offer,
  submit,
  onAgreed,
  onChanged,
}: {
  offer: Offer;
  submit: string;
  onAgreed: () => void;
  /** What is offered changed while it was on the screen. */
  onChanged: () => void;
}) {
  const { features, monthPaise, afterTrialsPaise, setupPaise, was, versions, newPrice } = offer;
  const [agreedTo, setAgreedTo] = useState<Offer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [openedAt] = useState(() => Date.now());
  // A tick counts only for what it was given to.
  const agreed = agreedTo === offer;
  const missing = notReady(offer);
  const texts = TEXTS.filter((t) => versions[t.page] !== null);
  const trials = features.filter((f) => f.kind === 'trial').map((f) => f.name);

  const setup = setupText(offer);
  const month = (paise: number) => `${rupees(paise)} a month`;
  const rows: [name: string, value: string, look: string][] = [
    ...(setup !== undefined
      ? ([
          ['Setup, once', setup, newSetup(offer) ? 'text-label-lg' : 'text-on-surface-variant'],
        ] as [string, string, string][])
      : []),
    ...(was && newPrice
      ? ([
          ['Now', month(was.monthPaise), 'text-on-surface-variant'],
          ['New', month(monthPaise), 'text-label-lg'],
        ] as [string, string, string][])
      : ([['Each month', rupees(monthPaise), 'text-label-lg']] as [string, string, string][])),
  ];

  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await callServer(AGREEMENT_PATH, {
        method: 'POST',
        body: {
          agreed: true,
          seen: offer.seen,
          seenSetup: offer.seenSetup,
          seenDeal: offer.seenDeal,
          ...(offer.seenLegal !== null ? { seenLegal: offer.seenLegal } : {}),
          terms: versions.terms,
          privacy: versions.privacy,
          refunds: versions.refunds,
        },
      });
      onAgreed();
    } catch (caught) {
      if (caught instanceof ServerError && caught.code === 'CHANGED_MEANWHILE') {
        setError('This has just changed. Read it again before you agree.');
        onChanged();
      } else {
        setError(errorText(caught));
      }
    }
    setBusy(false);
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {offer.texts.length > 0 && (
        <ul aria-label="What changed" className="flex flex-col gap-3">
          {offer.texts.map(({ page, number, startsOn, what }) => (
            <li key={`${page}${number}`}>
              <h3 className="text-title">
                {capital(TEXTS.find((t) => t.page === page)?.name ?? '')}
              </h3>
              <p className="text-caption text-on-surface-variant">From {day(startsOn)}</p>
              <p className="whitespace-pre-line wrap-anywhere">{what}</p>
            </li>
          ))}
        </ul>
      )}
      <FeatureList features={features} before={was?.features} at={openedAt} />
      <div>
        {rows.length > 1 ? (
          <dl className={LIST}>
            {rows.map(([name, value, look]) => (
              <div key={name} className={`flex justify-between gap-3 px-4 py-3 ${look}`}>
                <dt>{name}</dt>
                <dd className="text-right">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <>
            <p className="text-caption text-on-surface-variant">Each month</p>
            <p className="text-headline tabular-nums">{rupees(monthPaise)}</p>
          </>
        )}
        {trials.length > 0 && (
          <p className="mt-1 text-on-surface-variant">
            {rupees(afterTrialsPaise)} a month if you keep {trials.join(', ')} after the trial. We
            ask you again first.
          </p>
        )}
      </div>
      {offer.legal && (was === null || newPrice) && (
        <div className="flex flex-col gap-2">
          <Parties legal={offer.legal} deal={offer.deal} />
          <p className="text-on-surface-variant">
            Something not right?{' '}
            <a className="underline" href="#/settings/legal">
              Change your details
            </a>
          </p>
        </div>
      )}
      {missing === 'legal' ? (
        <p>
          Your agreement needs your legal name and address first.{' '}
          <a className="underline" href="#/settings/legal">
            Add your legal details
          </a>
        </p>
      ) : missing === 'texts' ? (
        <p>The terms of service are not published yet. Please check back later.</p>
      ) : (
        <Checkbox
          label={
            <>
              I agree to {offer.deal?.notes ? 'what is written above, ' : ''}these features and{' '}
              {setupPaise > 0 ? 'these prices' : 'this price'}, and to the{' '}
              {texts.map(({ page, name }, i) => (
                <Fragment key={page}>
                  {i > 0 && (i === texts.length - 1 ? ' and ' : ', ')}
                  <a
                    className="underline"
                    href={`${AGREEMENT_HASH}/new/${page}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {name}
                  </a>{' '}
                  (v{versions[page]})
                </Fragment>
              ))}
            </>
          }
          checked={agreed}
          onChange={(on) => {
            setAgreedTo(on ? offer : undefined);
            setError(undefined);
          }}
        />
      )}
      <Failure>{error}</Failure>
      <Button type="submit" busy={busy} disabled={!agreed || missing !== undefined} block>
        {submit}
      </Button>
      {was === null ? (
        <p className="text-caption text-on-surface-variant">
          Nothing is charged before you agree. You get a copy under Settings, Your agreement.
        </p>
      ) : (
        monthPaise > was.monthPaise && (
          <p className="text-caption text-on-surface-variant">
            Until you agree, you pay the old price.
          </p>
        )
      )}
    </form>
  );
}
