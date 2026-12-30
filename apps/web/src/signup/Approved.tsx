import { Button, Chip, Loading } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { Questions } from '../setup/Questions';
import { notReady, type Agreement } from '../agreement/data';
import { OfferForm } from '../agreement/OfferForm';
import { call, wordsFor, type Restaurant, type SetupStep } from './api';
import { Page, Problem } from './parts';

/** The restaurant is open: the features' own questions, then into the app. */
function Setup({ restaurant, onDone }: { restaurant: Restaurant; onDone: () => void }) {
  const [steps, setSteps] = useState<readonly SetupStep[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    call<{ steps: SetupStep[] }>('signup/setup').then(
      (answer) => setSteps(answer.steps),
      (e: unknown) => setError(wordsFor(e)),
    );
  }, []);
  if (error) return <Page title="Set up">{<Problem>{error}</Problem>}</Page>;
  if (!steps) return <Loading />;
  return (
    <Page
      title="Set up"
      lead={
        steps.length > 0
          ? `A few questions for ${restaurant.name}. You can change them later.`
          : `${restaurant.name} is ready. There is nothing to answer.`
      }
    >
      <Questions steps={steps} />
      <Button onClick={onDone} block>
        Go to your restaurant
      </Button>
    </Page>
  );
}

export function Approved({ restaurant, onDone }: { restaurant: Restaurant; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [agreement, setAgreement] = useState<Agreement>();
  const [error, setError] = useState<string>();
  const { id, status } = restaurant;
  const load = useCallback(() => {
    setError(undefined);
    // The agreement belongs to the restaurant that is open.
    call('auth/select-tenant', { method: 'POST', body: { tenantId: id } })
      .then(() => call<Agreement>('agreement'))
      .then(setAgreement, (e: unknown) => setError(wordsFor(e)));
  }, [id]);
  useEffect(() => {
    if (status === 'active') load();
  }, [load, status]);

  if (open) return <Setup restaurant={restaurant} onDone={onDone} />;
  if (status !== 'active') {
    return (
      <Page title="This restaurant is paused" lead={restaurant.name}>
        <p>Write to us to find out why and what to do.</p>
      </Page>
    );
  }
  const lead = [restaurant.name, restaurant.city].filter(Boolean).join(', ');
  if (!agreement) {
    return (
      <Page title="Approved" lead={lead}>
        {error ? (
          <>
            <Problem>{error}</Problem>
            <Button onClick={load} block>
              Try again
            </Button>
          </>
        ) : (
          <Loading />
        )}
      </Page>
    );
  }
  const { offer } = agreement;
  // Agreed already.
  if (!offer) {
    return (
      <Page title="Approved" lead={lead}>
        <div>
          <Chip status="ready" />
        </div>
        <p>Your features are switched on. Set up your restaurant next.</p>
        <Button onClick={() => setOpen(true)} block>
          Set up the restaurant
        </Button>
      </Page>
    );
  }
  // The app asks for the yes, and leads to what is missing.
  if (notReady(offer) !== undefined) {
    return (
      <Page title="Approved" lead={lead}>
        <p>Your restaurant is approved. Agree to your features and price to start.</p>
        <Button onClick={onDone} block>
          Continue
        </Button>
      </Page>
    );
  }
  return (
    <Page title="Approved" lead={lead}>
      <h2 className="text-title">{restaurant.name} Bundle</h2>
      <OfferForm
        offer={offer}
        submit="Agree and set up"
        onChanged={load}
        onAgreed={() => setOpen(true)}
      />
    </Page>
  );
}
