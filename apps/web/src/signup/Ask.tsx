import { ServerError } from '@flicker/dock-sdk/ui';
import { Checkbox, cx, Field, TableDrawing } from '@flicker/ui';
import { Circle, CircleCheckBig } from 'lucide-react';
import { useState } from 'react';
import { detailsOf, draftOf, LegalFields } from '../legal/LegalFields';
import { call, rupees, wordsFor, type Feature, type Kind, type Signup } from './api';
import { Form, Page, Problem, useAction } from './parts';
import { go, goBack, keep, kept, type AskStep } from './steps';

/** The public site, for the pages the owner agrees to. Set when the app is built. */
declare const SITE_URL: string;

interface Typed {
  /** Whose request this is. */
  readonly email: string;
  /** Kept, so that sending again after a lost answer asks for the same restaurant. */
  readonly id: string;
  readonly kind: string | undefined;
  readonly picked: readonly string[];
  readonly form: { restaurantName: string; city: string; contactName: string; phone: string };
  readonly legal: ReturnType<typeof draftOf>;
  readonly agreed: boolean;
  /** The versions the owner had in front of them, so that a refresh cannot swap them silently. */
  readonly seenLegal: { readonly terms: string | null; readonly privacy: string | null };
}

/** What is picked, with everything those features need. */
function withNeeded(picked: ReadonlySet<string>, features: readonly Feature[]): Set<string> {
  const all = new Set(picked);
  for (const f of features) if (picked.has(f.dockId)) f.needs.forEach((id) => all.add(id));
  return all;
}

export function Ask({
  step: at,
  signup,
  onSent,
  onReload,
}: {
  step: AskStep;
  signup: Signup;
  onSent: () => void;
  onReload: () => void;
}) {
  const { features, kinds } = signup;
  const [typed, setTyped] = useState<Typed>(() => {
    const before = kept<Typed>('request');
    return {
      email: signup.email,
      id: crypto.randomUUID(),
      kind: undefined,
      picked: [],
      form: { restaurantName: '', city: '', contactName: '', phone: '' },
      legal: draftOf(null),
      agreed: false,
      seenLegal: { terms: signup.termsVersion, privacy: signup.privacyVersion },
      ...(before.email === signup.email ? before : {}),
    };
  });
  const { id, form, legal, agreed, seenLegal } = typed;
  const change = (next: Partial<Typed>) =>
    setTyped((now) => {
      const all = { ...now, ...next };
      keep('request', all);
      return all;
    });
  const kind = kinds.find((k) => k.id === typed.kind);
  const picked = new Set(typed.picked);
  const [tried, setTried] = useState(false);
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
    change({
      kind: next.id,
      picked: sale.filter((f) => next.docks.includes(f.dockId)).map((f) => f.dockId),
    });
  };
  const toggle = (feature: Feature, on: boolean) => {
    const next = new Set(wanted);
    if (on) next.add(feature.dockId);
    else {
      // What needs it goes too.
      next.delete(feature.dockId);
      for (const f of features) if (f.needs.includes(feature.dockId)) next.delete(f.dockId);
    }
    change({ picked: [...next] });
  };

  // An address opened too early shows the first step that still needs something.
  const filled = [form.restaurantName, form.city, form.contactName].every((text) => text.trim());
  const step = !kind
    ? 'kind'
    : at !== 'kind' && sale.length > 0 && chosen.length === 0
      ? 'features'
      : at === 'legal' && !filled
        ? 'details'
        : at;

  // On a wide screen: what is done, and a way back to each of it.
  const beside = (
    <ol
      aria-label="Steps"
      className="divide-y divide-outline-variant border-y border-outline-variant"
    >
      {[
        { to: undefined, name: 'Account', note: signup.email },
        { to: 'kind' as const, name: 'Kind of place', note: kind?.name },
        { to: 'features' as const, name: 'Features', note: chosen.map((f) => f.name).join(', ') },
        { to: 'details' as const, name: 'Your restaurant', note: form.restaurantName },
        { to: 'legal' as const, name: 'Legal details', note: undefined },
      ].map(({ to, name, note }, i, all) => {
        const now = all.findIndex((s) => s.to === step);
        const done = i < now;
        const Icon = done ? CircleCheckBig : Circle;
        return (
          <li key={name} className="flex min-h-14 items-center gap-3 py-2">
            <Icon
              aria-hidden
              className={cx('size-5 shrink-0', done ? 'text-primary' : 'text-on-surface-variant')}
            />
            <span className="min-w-0 grow">
              <span className="block text-label-lg">{name}</span>
              <span className="block text-on-surface-variant">
                {i === now ? 'You are here' : done && note}
              </span>
            </span>
            {done && to && (
              <button
                type="button"
                aria-label={`Change: ${name}`}
                className="min-h-touch px-2 underline underline-offset-4"
                onClick={() => go(to)}
              >
                Change
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );

  if (step === 'kind') {
    return (
      <Page
        beside={beside}
        lead="We tick the features that suit it. You can change them on the next page."
        step="Step 2 of 5"
        title="What kind of place do you run?"
        onBack={() => goBack('')}
      >
        <Form submit="Continue" busy={false} disabled={!kind} onSubmit={() => go('features')}>
          <fieldset className="divide-y divide-outline-variant border-y border-outline-variant">
            <legend className="sr-only">Kind of place</legend>
            {kinds.map((k) => (
              <label key={k.id} className="flex cursor-pointer items-center gap-3 py-3">
                <input
                  type="radio"
                  name="kind"
                  className="size-5 shrink-0 accent-primary"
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
      <Page
        beside={beside}
        step="Step 3 of 5"
        title={sale.length > 0 ? 'Tick what you want' : 'There is nothing to tick yet'}
        lead={
          sale.length === 0
            ? 'We have not opened any features for sign-up today. Send your request now, and we choose them with you before we approve it.'
            : chosen.length > 0
              ? 'We ticked these for your kind of place. Change what you like.'
              : undefined
        }
        onBack={() => goBack('kind')}
      >
        <Form
          submit={sale.length > 0 ? 'Continue' : 'Continue without features'}
          busy={false}
          disabled={sale.length > 0 && chosen.length === 0}
          onSubmit={() => go('details')}
        >
          {sale.length === 0 ? (
            <TableDrawing of="closed" className="mx-auto my-6 w-72" />
          ) : (
            <ul className="divide-y divide-outline-variant border-y border-outline-variant">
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
          {sale.length > 0 && soon.length > 0 && (
            <p className="text-caption text-on-surface-variant">
              More features come later. You can add them then.
            </p>
          )}
          {sale.length > 0 && (
            <div aria-live="polite">
              <p className="flex items-baseline justify-between gap-3">
                <span className="text-title">Each month</span>
                <span className="text-headline tabular-nums">
                  {total === 0 ? 'Free' : rupees(total)}
                </span>
              </p>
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
      change({ form: { ...form, [key]: e.target.value } }),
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
        keep('request', undefined);
        onSent();
      } catch (e) {
        if (e instanceof ServerError && e.code === 'CHANGED_MEANWHILE') {
          change({ agreed: false });
          try {
            const fresh = await call<Signup>('signup');
            change({ seenLegal: { terms: fresh.termsVersion, privacy: fresh.privacyVersion } });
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
      <Page
        beside={beside}
        step="Step 4 of 5"
        title="Your restaurant"
        onBack={() => goBack('features')}
      >
        <Form submit="Continue" busy={false} onSubmit={() => go('legal')}>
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
    <Page
      beside={beside}
      step="Step 5 of 5"
      title="Legal details"
      lead="For your bills and your agreement."
      onBack={() => goBack('details')}
    >
      <Form submit="Send request" busy={busy} disabled={!agreed || !legalReady} onSubmit={send}>
        <LegalFields value={legal} onChange={(next) => change({ legal: next })} tried={tried} />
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
          onChange={(next) => change({ agreed: next })}
        />
        <Problem>{error}</Problem>
      </Form>
    </Page>
  );
}
