import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Field, Select, Toggle } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { SetupStep } from '../signup/api';
import { Problem, useAction } from '../signup/parts';
import { isPreparing } from './preparing';

type Value = boolean | string | number;

const saveAnswers = (dockId: string, answers: Record<string, Value>) =>
  callServer(`/api/settings/${dockId}`, {
    method: 'PATCH',
    body: answers,
    signInStep: true,
    // The sign-up page shows its own sign-in. While preparing, the app must hear of an answer.
    quiet: !isPreparing(),
  });

function Question({
  question,
  onAnswer,
}: {
  question: SetupStep['questions'][number];
  onAnswer: (value: Value) => Promise<unknown>;
}) {
  const [value, setValue] = useState<Value>(question.value);
  const [lastSaved, setLastSaved] = useState<Value>(question.value);
  const { error, run } = useAction();
  const save = (next: Value) =>
    run(async () => {
      await onAnswer(next);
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
export function Questions({ steps, onDone }: { steps: readonly SetupStep[]; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const given = useRef(new Map<string, Promise<unknown>>());
  const answer = (dockId: string, key: string, value: Value) => {
    const saving = saveAnswers(dockId, { [key]: value });
    given.current.set(`${dockId}.${key}`, saving);
    return saving;
  };
  /** What was left as it stood is an answer too. */
  const finish = () =>
    run(async () => {
      await Promise.all(given.current.values());
      for (const { dockId, questions } of steps) {
        const left = questions.filter(
          (q) => !q.answered && !given.current.has(`${dockId}.${q.key}`),
        );
        if (left.length === 0) continue;
        await saveAnswers(dockId, Object.fromEntries(left.map((q) => [q.key, q.value])));
      }
      onDone();
    });
  return (
    <>
      {steps.map((step) => (
        <section
          key={step.dockId}
          aria-label={step.name}
          className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-3"
        >
          <h2 className="text-title">{step.name}</h2>
          {step.questions.map((question) => (
            <Question
              key={question.key}
              question={question}
              onAnswer={(value) => answer(step.dockId, question.key, value)}
            />
          ))}
        </section>
      ))}
      <Problem>{error}</Problem>
      <Button block busy={busy} onClick={finish}>
        Done
      </Button>
    </>
  );
}
