import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, useToast } from '@flicker/ui';
import { useState } from 'react';
import { downloadFile } from '../base-records/download';
import { rupees } from '../base-records/words';
import { errorText } from '../base/errors';
import { Failure, LinkRow, LIST, Page, Waiting } from '../base/parts';
import {
  AGREEMENT_HASH,
  AGREEMENT_PATH,
  capital,
  day,
  dayAndTime,
  offerText,
  TEXTS,
  type Agreement,
  type Entry,
  type Versions,
} from './data';
import { PAY_HASH, usePay } from '../pay/data';
import { FeatureList } from './FeatureList';
import { OfferForm } from './OfferForm';
import { PublishedTextPage } from './TextPage';

/** Settings, Your agreement. `rest` is `new`, `signup` or an entry's id, and then maybe a text. */
export default function AgreementPages({ rest }: { rest: string }) {
  const { data, error, reload } = useServer<Agreement>(AGREEMENT_PATH);
  const { pay } = usePay();
  const [which = '', text] = rest.split('/');
  if (!data) {
    return (
      <Page back={which ? AGREEMENT_HASH : undefined}>
        <Waiting error={error} retry={reload} />
      </Page>
    );
  }
  const { offer, entries, signup } = data;
  const entry = entries.find((e) => e.id === which);
  const versions: Versions | undefined =
    which === 'new'
      ? // Opened from the tick box, which may have been agreed to since.
        (offer?.versions ?? entries[0]?.versions)
      : which === 'signup'
        ? signup
          ? { terms: signup.terms, privacy: signup.privacy, refunds: null }
          : undefined
        : entry?.versions;
  const page = TEXTS.find((t) => t.page === text)?.page;
  const number = page && versions?.[page];
  if (page && number) {
    return <PublishedTextPage page={page} number={number} back={`${AGREEMENT_HASH}/${which}`} />;
  }

  if (which === 'new' && offer) {
    // A higher price than autopay may take needs a new approval too.
    const autopay = pay?.autopay ?? null;
    const aboveLimit = autopay !== null && offer.monthPaise > autopay.maxPaise;
    return (
      <Page back={AGREEMENT_HASH}>
        <h2 className="text-headline">
          {offer.was ? 'Your new price' : 'Your features and price'}
        </h2>
        <OfferForm
          offer={offer}
          submit={
            aboveLimit
              ? `Agree and approve ${autopay?.method === 'upi' ? 'autopay' : 'card'}`
              : 'Agree'
          }
          onChanged={reload}
          onAgreed={() => {
            reload();
            // Straight on to paying it, when that is possible here and not set up yet.
            window.location.hash = aboveLimit
              ? `${PAY_HASH}/${autopay?.method ?? 'card'}`
              : pay && autopay === null && (pay.ways.once || pay.ways.card || pay.ways.upi)
                ? PAY_HASH
                : AGREEMENT_HASH;
          }}
        />
      </Page>
    );
  }
  if (entry) return <EntryPage entry={entry} />;
  if (which === 'signup' && signup && versions) {
    return (
      <Page back={AGREEMENT_HASH}>
        <div>
          <h2 className="text-headline">Sign-up</h2>
          <p className="text-on-surface-variant">Agreed on {dayAndTime(signup.at)}</p>
        </div>
        <Texts versions={versions} at={which} />
      </Page>
    );
  }

  return (
    <Page>
      <h2 className="text-headline">Your agreement</h2>
      {offer && (
        <ul aria-label="To agree to" className={LIST}>
          <LinkRow
            href={`${AGREEMENT_HASH}/new`}
            title="Agree to your features and price"
            note={offerText(offer)}
          />
        </ul>
      )}
      {entries.length > 0 || signup ? (
        <ul aria-label="Agreed" className={LIST}>
          {entries.map((e) => (
            <LinkRow
              key={e.id}
              href={`${AGREEMENT_HASH}/${e.id}`}
              title={`${rupees(e.monthPaise)} a month`}
              note={`Agreed on ${day(e.acceptedAt)}`}
            />
          ))}
          {signup && (
            <LinkRow
              href={`${AGREEMENT_HASH}/signup`}
              title="Sign-up"
              note={`Terms and privacy policy, ${day(signup.at)}`}
            />
          )}
        </ul>
      ) : (
        <Empty title="Nothing agreed yet">What you agree to is kept here.</Empty>
      )}
    </Page>
  );
}

function Texts({ versions, at }: { versions: Versions; at: string }) {
  return (
    <ul aria-label="Texts" className={LIST}>
      {TEXTS.filter((t) => versions[t.page] !== null).map(({ page, name }) => (
        <LinkRow
          key={page}
          href={`${AGREEMENT_HASH}/${at}/${page}`}
          title={capital(name)}
          note={`Version ${versions[page]}`}
        />
      ))}
    </ul>
  );
}

function EntryPage({ entry }: { entry: Entry }) {
  const { id, legal, features, monthPaise, afterTrialsPaise, setupPaise } = entry;
  const [busy, setBusy] = useState<'file' | 'email'>();
  const [error, setError] = useState<string>();
  const toast = useToast();
  const run = async (what: 'file' | 'email', work: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setError(undefined);
    try {
      await work();
      toast(done);
    } catch (caught) {
      const code = caught instanceof ServerError ? caught.code : undefined;
      setError(
        what === 'file'
          ? 'The download failed. Check the internet and try again.'
          : code === 'RATE_LIMITED'
            ? 'It was sent a few times already. Try again tomorrow.'
            : code === 'SERVICE_UNAVAILABLE'
              ? 'The email could not be sent. Try again later, or download it.'
              : errorText(caught),
      );
    }
    setBusy(undefined);
  };
  return (
    <Page back={AGREEMENT_HASH}>
      <div className="wrap-anywhere">
        <h2 className="text-headline">{rupees(monthPaise)} a month</h2>
        <p className="text-on-surface-variant">
          Agreed on {dayAndTime(entry.acceptedAt)}, by {entry.acceptedEmail}
        </p>
      </div>
      <FeatureList features={features} at={new Date(entry.acceptedAt).getTime()} />
      {afterTrialsPaise !== monthPaise && (
        <p className="text-on-surface-variant">
          {rupees(afterTrialsPaise)} a month if every feature on trial is kept.
        </p>
      )}
      {setupPaise > 0 && (
        <p className="text-on-surface-variant">{rupees(setupPaise)} once, for the setup.</p>
      )}
      <dl className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-4 wrap-anywhere">
        {[
          ['Legal name', legal.legalName],
          ['Address', legal.address],
          ['GSTIN', legal.gstin ?? 'Not registered'],
          ['FSSAI number', legal.fssai],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-caption text-on-surface-variant">{name}</dt>
            <dd className="text-label-lg">{value}</dd>
          </div>
        ))}
      </dl>
      <Texts versions={entry.versions} at={id} />
      <Failure>{error}</Failure>
      <Button
        block
        busy={busy === 'file'}
        onClick={() =>
          void run(
            'file',
            () => downloadFile(`${AGREEMENT_PATH}/${id}/file`, 'GET', 'agreement.txt'),
            'Downloaded',
          )
        }
      >
        Download
      </Button>
      <Button
        block
        look="secondary"
        busy={busy === 'email'}
        onClick={() =>
          void run(
            'email',
            () => callServer(`${AGREEMENT_PATH}/${id}/email`, { method: 'POST', body: {} }),
            'Sent to your email',
          )
        }
      >
        Send to my email
      </Button>
    </Page>
  );
}
