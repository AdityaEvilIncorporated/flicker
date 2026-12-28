import { Button, Chip, TextArea } from '@flicker/ui';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { call, type Restaurant } from './api';
import { Form, Page, Problem, useAction } from './parts';

/** Between asking and the answer, with the team's question if there is one. */
export function Waiting({
  restaurant,
  onChange,
}: {
  restaurant: Restaurant;
  onChange: () => void;
}) {
  const [answer, setAnswer] = useState('');
  const { busy, error, run } = useAction();
  const asked = restaurant.state === 'question' && restaurant.answer === null;
  const send = () =>
    run(async () => {
      try {
        await call('signup/answer', {
          method: 'POST',
          body: { question: restaurant.question, answer },
        });
      } finally {
        // Also after a refusal, which means there is something newer to see.
        onChange();
      }
    });

  return (
    <Page
      title={asked ? 'We have a question' : 'Request sent'}
      lead={[restaurant.name, restaurant.city].filter(Boolean).join(', ')}
    >
      <div>
        <Chip
          status={asked ? 'overdue' : 'queued'}
          label={asked ? 'Needs your answer' : 'Being checked'}
        />
      </div>
      {asked ? (
        <Form submit="Send answer" busy={busy} disabled={!answer.trim()} onSubmit={send}>
          <p className="rounded-md border border-outline-variant bg-surface-bright p-3">
            {restaurant.question}
          </p>
          <TextArea
            label="Your answer"
            maxLength={1000}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <Problem>{error}</Problem>
        </Form>
      ) : (
        <p>
          We check every request by hand and send you an email with the answer. You can close this
          page and come back.
        </p>
      )}
      <p className="text-on-surface-variant">
        While you wait, have your menu, your table numbers and your staff list ready.
      </p>
      <Button
        look="secondary"
        icon={<RefreshCw aria-hidden className="size-5" />}
        onClick={onChange}
        block
      >
        Check again
      </Button>
    </Page>
  );
}
