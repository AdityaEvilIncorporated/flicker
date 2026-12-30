import { ServerError } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, cx, Field } from '@flicker/ui';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { detailsOf, draftOf, LegalFields } from '../legal/LegalFields';
import { call, rupees, wordsFor, type Feature, type Kind, type Signup } from './api';
import { Form, Page, Problem, useAction } from './parts';

/** The public site, for the pages the owner agrees to. Set when the app is built. */
declare const SITE_URL: string;

function Back({ onClick }: { onClick: () => void }) {
  return (
    <Button
      look="quiet"
      className="self-start"
      icon={<ArrowLeft aria-hidden className="size-5" />}
      onClick={onClick}
    >
      Back
    </Button>
  );
}

/** What is picked, with everything those features need. */
function withNeeded(picked: ReadonlySet<string>, features: readonly Feature[]): Set<string> {
  const all = new Set(picked);
  for (const f of features) if (picked.has(f.dockId)) f.needs.forEach((id) => all.add(id));
  return all;
}

export function Ask({
  signup,
  onSent,
  onReload,
}: {
  signup: Signup;
  onSent: () => void;
  onReload: () => void;
}) {
  const { features, kinds } = signup;
  const [step, setStep] = useState<'kind' | 'features' | 'details' | 'legal'>('kind');
  const [kind, setKind] = useState<Kind>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState({ restaurantName: '', city: '', contactName: '', phone: '' });
  const [legal, setLegal] = useState(() => draftOf(null));
  const [tried, setTried] = useState(false);
  const [agreed, setAgreed] = useState(false);
  // Keep the versions the owner actually viewed so background refreshes cannot swap them silently.
  const [seenLegal, setSeenLegal] = useState({
    terms: signup.termsVersion,
    privacy: signup.privacyVersion,
  });
  // Kept, so that sending again after a lost answer asks for the same restaurant.
  const [id] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useAction();

  const saleIds = new Set(features.filter((f) => f.pricePaise !== null).map((f) => f.dockId));
  const sale = features.filter(
    (f) => f.pricePaise !== null && f.needs.every((id) => saleIds.has(id)),
  );
  const availableIds = new Set(sale.map((f) => f.dockId));
  const wanted = withNeeded(picked, features);
  const chosen = sale.filter((f) => wanted.has(f.dockId));
  const total = chosen.reduce((sum, f) => sum + (f.pricePaise ?? 0), 0);
  const nameOf = (dockId: string) => features.find((f) => f.dockId === dockId)?.name ?? dockId;

  const choose = (next: Kind) => {
    setKind(next);
    setPicked(new Set(sale.filter((f) => next.docks.includes(f.dockId)).map((f) => f.dockId)));
  };
  const toggle = (feature: Feature, on: boolean) => {
    const next = new Set(wanted);
    if (on) next.add(feature.dockId);
    else {
      // What needs it goes too.
      next.delete(feature.dockId);
      for (const f of features) if (f.needs.includes(feature.dockId)) next.delete(f.dockId);
    }
    setPicked(next);
  };

  if (step === 'kind') {
    return (
      <Page step="Step 2 of 5" title="What kind of place do you run?">
        <Form submit="Continue" busy={false} disabled={!kind} onSubmit={() => setStep('features')}>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">Kind of place</legend>
            {kinds.map((k) => (
              <label
                key={k.id}
                className={cx(
                  'flex cursor-pointer gap-3 rounded-md border bg-surface-bright p-3',
                  kind?.id === k.id ? 'border-primary' : 'border-outline-variant',
                )}
              >
                <input
                  type="radio"
                  name="kind"
                  className="mt-1 size-5 shrink-0 accent-primary"
                  checked={kind?.id === k.id}
                  onChange={() => choose(k)}
                />
                <span>
                  <span className="block text-label-lg">{k.name}</span>
                  <span className="block text-caption text-on-surface-variant">{k.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </Form>
      </Page>
    );
  }

  if (step === 'features') {
    const soon = features.filter((f) => !availableIds.has(f.dockId));
    return (
      <Page step="Step 3 of 5" title="Pick your features">
        <Back onClick={() => setStep('kind')} />
        <Form
          submit="Continue"
          busy={false}
          disabled={sale.length > 0 && chosen.length === 0}
          onSubmit={() => setStep('details')}
        >
          {sale.length === 0 ? (
            <p>
              No feature is on sale yet. Send your request anyway, and we tell you when they are
              ready.
            </p>
          ) : (
            <ul className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright px-3">
              {sale.map((f) => (
                <li key={f.dockId} className="py-1">
                  <Checkbox
                    label={f.name}
                    hint={
                      f.needs.length > 0
                        ? `Comes with ${f.needs.map(nameOf).join(', ')}`
                        : undefined
                    }
                    checked={wanted.has(f.dockId)}
                    onChange={(on) => toggle(f, on)}
                  />
                </li>
              ))}
            </ul>
          )}
          {soon.length > 0 && (
            <p className="text-caption text-on-surface-variant">
              Coming later: {soon.map((f) => f.name).join(', ')}.
            </p>
          )}
          {sale.length > 0 && (
            <div aria-live="polite" className="border-t border-outline-variant pt-3">
              <p className="text-caption text-on-surface-variant">Each month</p>
              <p className="text-headline tabular-nums">{rupees(total)}</p>
              <p className="text-caption text-on-surface-variant">
                From our price list. We confirm it when we approve, and nothing is charged before
                you agree.
              </p>
            </div>
          )}
        </Form>
      </Page>
    );
  }

  const legalReady = seenLegal.terms !== null && seenLegal.privacy !== null;
  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) =>
      setForm((now) => ({ ...now, [key]: e.target.value })),
  });
  const legalWords = (e: unknown) =>
    e instanceof ServerError && e.code === 'CHANGED_MEANWHILE'
      ? 'The terms of service or privacy policy changed. Review them and agree again.'
      : wordsFor(e);
  const send = () => {
    setTried(true);
    const details = detailsOf(legal);
    if (details === undefined) return;
    run(async () => {
      if (seenLegal.terms === null || seenLegal.privacy === null) return;
      const { phone, ...rest } = form;
      try {
        await call('signup/request', {
          method: 'POST',
          body: {
            id,
            ...rest,
            legal: details,
            ...(phone.trim() ? { contactPhone: phone.trim() } : {}),
            businessType: kind?.id,
            dockIds: chosen.map((f) => f.dockId),
            agreed,
            termsVersion: seenLegal.terms,
            privacyVersion: seenLegal.privacy,
          },
        });
        onSent();
      } catch (e) {
        if (e instanceof ServerError && e.code === 'CHANGED_MEANWHILE') {
          setAgreed(false);
          try {
            const fresh = await call<Signup>('signup');
            setSeenLegal({ terms: fresh.termsVersion, privacy: fresh.privacyVersion });
          } catch {
            // Keep showing the change error; parent reload refreshes when back online.
          }
          onReload();
        }
        throw e;
      }
    }, legalWords);
  };
  const page = (path: string, words: string) =>
    SITE_URL ? (
      <a className="underline" href={`${SITE_URL}/${path}`} target="_blank" rel="noreferrer">
        {words}
      </a>
    ) : (
      words
    );

  if (step === 'details') {
    return (
      <Page step="Step 4 of 5" title="Your restaurant">
        <Back onClick={() => setStep('features')} />
        <Form submit="Continue" busy={false} onSubmit={() => setStep('legal')}>
          <Field
            label="Restaurant name"
            required
            maxLength={120}
            autoComplete="organization"
            {...field('restaurantName')}
          />
          <Field
            label="City"
            required
            maxLength={80}
            autoComplete="address-level2"
            {...field('city')}
          />
          <Field
            label="Your name"
            required
            maxLength={120}
            autoComplete="name"
            {...field('contactName')}
          />
          <Field
            label="Mobile number (optional)"
            type="tel"
            pattern="\+?[0-9][0-9 \-]{3,18}"
            autoComplete="tel"
            {...field('phone')}
          />
        </Form>
      </Page>
    );
  }

  return (
    <Page step="Step 5 of 5" title="Legal details" lead="For your bills and your agreement.">
      <Back onClick={() => setStep('details')} />
      <Form submit="Send request" busy={busy} disabled={!agreed || !legalReady} onSubmit={send}>
        <LegalFields value={legal} onChange={setLegal} tried={tried} />
        {!legalReady && (
          <p className="text-caption text-on-surface-variant">
            The terms of service and privacy policy are not published yet. Please check back later.
          </p>
        )}
        <Checkbox
          label={
            <>
              I agree to the {page('terms', 'terms of service')}
              {seenLegal.terms !== null && ` (v${seenLegal.terms})`} and the{' '}
              {page('privacy', 'privacy policy')}
              {seenLegal.privacy !== null && ` (v${seenLegal.privacy})`}
            </>
          }
          checked={agreed}
          onChange={setAgreed}
        />
        <Problem>{error}</Problem>
      </Form>
    </Page>
  );
}
