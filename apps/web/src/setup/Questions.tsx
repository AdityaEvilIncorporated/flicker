import { callServer } from '@flicker/dock-sdk/ui';
import { Field, Select, Toggle } from '@flicker/ui';
import { useState } from 'react';
import type { SetupStep } from '../signup/api';
import { Problem, useAction } from '../signup/parts';
import { isPreparing } from './preparing';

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
      await callServer(`/api/settings/${dockId}`, {
        method: 'PATCH',
        body: { [question.key]: next },
        signInStep: true,
        // The sign-up page shows its own sign-in. While preparing, the app must hear of an answer.
        quiet: !isPreparing(),
      });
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
      ) : question.choices ? (
        <Select
          label={question.prompt}
          value={String(value)}
          options={question.choices}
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

/** Each feature's own questions. An answer is saved as soon as it is given. */
export function Questions({ steps }: { steps: readonly SetupStep[] }) {
  return steps.map((step) => (
    <section
      key={step.dockId}
      aria-label={step.name}
      className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-3"
    >
      <h2 className="text-title">{step.name}</h2>
      {step.questions.map((question) => (
        <Question key={question.key} dockId={step.dockId} question={question} />
      ))}
    </section>
  ));
}
