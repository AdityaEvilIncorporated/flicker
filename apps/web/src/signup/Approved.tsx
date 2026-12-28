import { Button, Chip, Field, Loading, Toggle } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { call, wordsFor, type Restaurant, type SetupStep } from './api';
import { Page, Problem, useAction } from './parts';

type Value = boolean | string | number;

function Question({
  dockId,
  question,
}: {
  dockId: string;
  question: SetupStep['questions'][number];
}) {
  const [value, setValue] = useState<Value>(question.value);
  const [lastSaved, setLastSaved] = useState<Value>(question.value);
  const { error, run } = useAction();
  const save = (next: Value) =>
    run(async () => {
      await call(`settings/${dockId}`, { method: 'PATCH', body: { [question.key]: next } });
      setLastSaved(next);
    });
  return (
    <div className="flex flex-col gap-1">
      {question.type === 'boolean' ? (
        <Toggle
          label={question.prompt}
          checked={value === true}
          onChange={(next) => {
            setValue(next);
            save(next);
          }}
        />
      ) : (
        <Field
          label={question.prompt}
          inputMode={question.type === 'number' ? 'decimal' : undefined}
          value={String(value)}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => {
            const raw = String(value);
            if (question.type === 'number' && raw.trim() === '') return;
            const next = question.type === 'number' ? Number(raw) : raw;
            if (next !== lastSaved && (question.type !== 'number' || Number.isFinite(next))) {
              save(next);
            }
          }}
        />
      )}
      <Problem>{error}</Problem>
    </div>
  );
}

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
      {steps.map((step) => (
        <section
          key={step.dockId}
          className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-3"
        >
          <h2 className="text-title">{step.name}</h2>
          {step.questions.map((question) => (
            <Question key={question.key} dockId={step.dockId} question={question} />
          ))}
        </section>
      ))}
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
