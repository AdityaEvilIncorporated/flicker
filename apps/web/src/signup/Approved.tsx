import { Button, Chip, Loading } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { notReady, type Agreement } from '../agreement/data';
import { OfferForm } from '../agreement/OfferForm';
import { call, wordsFor, type Restaurant } from './api';
import { Page, Problem } from './parts';

export function Approved({ restaurant, onDone }: { restaurant: Restaurant; onDone: () => void }) {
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

  if (status !== 'active') {
    return (
      <Page bar="Your restaurant" title="This restaurant is paused" lead={restaurant.name}>
        <p>Write to us to find out why and what to do.</p>
      </Page>
    );
  }
  const lead = [restaurant.name, restaurant.city].filter(Boolean).join(', ');
  if (!agreement) {
    return (
      <Page bar="Your restaurant" title="Approved" lead={lead}>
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
      <Page bar="Your restaurant" title="Approved" lead={lead}>
        <div>
          <Chip status="ready" />
        </div>
        <p>Your features are switched on. Set up your restaurant next.</p>
        <Button onClick={onDone} block>
          Set up the restaurant
        </Button>
      </Page>
    );
  }
  // The app asks for the yes, and leads to what is missing.
  if (notReady(offer) !== undefined) {
    return (
      <Page bar="Your restaurant" title="Approved" lead={lead}>
        <p>Your restaurant is approved. Agree to your features and price to start.</p>
        <Button onClick={onDone} block>
          Continue
        </Button>
      </Page>
    );
  }
  return (
    <Page bar="Your restaurant" title="Approved" lead={lead}>
      <h2 className="text-title">{restaurant.name} Bundle</h2>
      <OfferForm offer={offer} submit="Agree and set up" onChanged={load} onAgreed={onDone} />
    </Page>
  );
}
