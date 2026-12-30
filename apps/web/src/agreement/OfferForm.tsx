import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, Checkbox } from '@flicker/ui';
import { Fragment, useState } from 'react';
import { rupees } from '../base-records/words';
import { errorText } from '../base/errors';
import { Failure, LIST } from '../base/parts';
import { AGREEMENT_HASH, AGREEMENT_PATH, notReady, TEXTS, type Offer } from './data';
import { FeatureList } from './FeatureList';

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
  const { features, monthPaise, afterTrialsPaise, was, versions } = offer;
  const [agreedTo, setAgreedTo] = useState<Offer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [openedAt] = useState(() => Date.now());
  // A tick counts only for what it was given to.
  const agreed = agreedTo === offer;
  const missing = notReady(offer);
  const texts = TEXTS.filter((t) => versions[t.page] !== null);
  const trials = features.filter((f) => f.kind === 'trial').map((f) => f.name);

  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await callServer(AGREEMENT_PATH, {
        method: 'POST',
        body: {
          agreed: true,
          seen: offer.seen,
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
      <FeatureList features={features} before={was?.features} at={openedAt} />
      <div>
        {was ? (
          <dl className={LIST}>
            {[
              { name: 'Now', paise: was.monthPaise, look: 'text-on-surface-variant' },
              { name: 'New', paise: monthPaise, look: 'text-label-lg' },
            ].map(({ name, paise, look }) => (
              <div key={name} className={`flex justify-between gap-3 px-4 py-3 ${look}`}>
                <dt>{name}</dt>
                <dd>{rupees(paise)} a month</dd>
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
              I agree to these features and this price, and to the{' '}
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
