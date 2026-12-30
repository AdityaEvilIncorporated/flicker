import { Button, Chip, TextArea } from '@flicker/ui';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { beginSetup } from '../setup/preparing';
import { detailsOf, draftOf, LegalFields } from '../legal/LegalFields';
import { call, type Restaurant } from './api';
import { Form, Page, Problem, useAction } from './parts';

/** What the owner gave, and a way to put it right before the team decides. */
function Legal({ restaurant, onChange }: { restaurant: Restaurant; onChange: () => void }) {
  const { legal } = restaurant;
  const [draft, setDraft] = useState<ReturnType<typeof draftOf>>();
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useAction();
  const save = () => {
    setTried(true);
    const body = draft && detailsOf(draft);
    if (body === undefined) return;
    run(async () => {
      try {
        await call('signup/legal', { method: 'POST', body });
        setDraft(undefined);
      } finally {
        onChange();
      }
    });
  };
  return (
    <section className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-3">
      <h2 className="text-title">Legal details</h2>
      {draft ? (
        <Form submit="Save" busy={busy} onSubmit={save}>
          <LegalFields value={draft} onChange={setDraft} tried={tried} />
          <Problem>{error}</Problem>
        </Form>
      ) : (
        <>
          {legal ? (
            <dl className="flex flex-col gap-3">
              {[
                ['Legal name', legal.legalName],
                ['Address', legal.address],
                ['GSTIN', legal.gstin ?? 'Not registered'],
                ['FSSAI number', legal.fssai],
              ].map(([name, value]) => (
                <div key={name}>
                  <dt className="text-caption text-on-surface-variant">{name}</dt>
                  <dd className="text-label-lg">{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>We need your legal name, address, GSTIN and FSSAI number.</p>
          )}
          <Button
            look="secondary"
            onClick={() => {
              setTried(false);
              setDraft(draftOf(legal));
            }}
          >
            {legal ? 'Change' : 'Add'}
          </Button>
        </>
      )}
    </section>
  );
}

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
      <Legal restaurant={restaurant} onChange={onChange} />
      <section className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-3">
        <h2 className="text-title">Set up while you wait</h2>
        <p>Add your menu, tables and staff now. Guests see nothing until you are approved.</p>
        <Button onClick={beginSetup}>Start setting up</Button>
      </section>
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
