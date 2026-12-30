import { Button, Chip, Loading } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { Questions } from '../setup/Questions';
import { call, wordsFor, type Restaurant, type SetupStep } from './api';
import { Page, Problem, useAction } from './parts';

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
  const { busy, error, run } = useAction();
  if (open) return <Setup restaurant={restaurant} onDone={onDone} />;
  if (restaurant.status !== 'active') {
    return (
      <Page title="This restaurant is paused" lead={restaurant.name}>
        <p>Write to us to find out why and what to do.</p>
      </Page>
    );
  }
  return (
    <Page title="Approved" lead={[restaurant.name, restaurant.city].filter(Boolean).join(', ')}>
      <div>
        <Chip status="ready" />
      </div>
      <p>Your features are switched on. Set up your restaurant next.</p>
      <Problem>{error}</Problem>
      <Button
        busy={busy}
        onClick={() =>
          run(async () => {
            await call('auth/select-tenant', {
              method: 'POST',
              body: { tenantId: restaurant.id },
            });
            setOpen(true);
          })
        }
        block
      >
        Set up the restaurant
      </Button>
    </Page>
  );
}
