import { callServer, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Problem, useWork, Waiting } from '@flicker/dock-sdk/counter';
import { Button, Field, PageHeader, TextArea, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import { MOST_TOPICS } from '../rules';
import { PATH, SETUP, type Assistant } from './model';
import { REASONS } from './reasons';

/** What the server answers by itself on WhatsApp. */
export function AssistantPage({ canChange }: { canChange: boolean }) {
  const { data, error, reload } = useServer<{ assistant: Assistant }>(`${PATH}/assistant`);
  return (
    <>
      <PageHeader back={SETUP} title="Automatic answers" />
      {data ? (
        <AssistantForm first={data.assistant} canChange={canChange} onSaved={reload} />
      ) : (
        <Waiting error={error} reload={reload} what="the answers" />
      )}
    </>
  );
}

function AssistantForm({
  first,
  canChange,
  onSaved,
}: {
  first: Assistant;
  canChange: boolean;
  onSaved: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [active, setActive] = useState(first.active);
  const [topics, setTopics] = useState([...first.topics]);
  const off = !canChange || !online || busy;
  const change = (id: string, changes: { title?: string; words?: string }) =>
    setTopics(topics.map((one) => (one.id === id ? { ...one, ...changes } : one)));
  const whole = topics.every((one) => one.title.trim() !== '' && one.words.trim() !== '');
  return (
    <>
      <Toggle
        label="Answer guests by itself"
        hint="A guest who writes on WhatsApp gets a list to choose from: your menu, their own page, the questions below and “Ask a person”. Once one of you answers, it is silent. Each answer counts as a message of the month."
        checked={active}
        disabled={off}
        onChange={setActive}
      />
      <h2 className="text-title">What guests often ask</h2>
      {topics.map((one, i) => (
        <fieldset key={one.id} className="panel flex flex-col gap-3 p-4">
          <legend className="sr-only">Question {i + 1}</legend>
          <Field
            label="Title"
            hint="For example: Opening hours"
            autoComplete="off"
            maxLength={24}
            value={one.title}
            disabled={off}
            onChange={(e) => change(one.id, { title: e.target.value })}
          />
          <TextArea
            label="Answer"
            rows={3}
            maxLength={600}
            value={one.words}
            disabled={off}
            onChange={(e) => change(one.id, { words: e.target.value })}
          />
          <Button
            look="quiet"
            disabled={off}
            onClick={() => setTopics(topics.filter(({ id }) => id !== one.id))}
          >
            Remove
          </Button>
        </fieldset>
      ))}
      {topics.length < MOST_TOPICS && (
        <Button
          look="secondary"
          disabled={off}
          onClick={() => setTopics([...topics, { id: crypto.randomUUID(), title: '', words: '' }])}
        >
          Add a question
        </Button>
      )}
      <Problem text={problem} />
      <Button
        busy={busy}
        disabled={off || !whole}
        onClick={() =>
          void run(async () => {
            setProblem(undefined);
            await callServer(`${PATH}/assistant`, {
              method: 'POST',
              body: { id: crypto.randomUUID(), active, topics },
            });
            toast('Saved');
            onSaved();
          }, setProblem)
        }
      >
        Save answers
      </Button>
    </>
  );
}
