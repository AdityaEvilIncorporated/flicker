import { Button, TextArea } from '@flicker/ui';
import { useState } from 'react';
import { beginSetup } from '../setup/preparing';
import { detailsOf, draftOf, LegalFields } from '../legal/LegalFields';
import { call, type Feature, type Restaurant } from './api';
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
    <section className="flex flex-col gap-1">
      <h2 className="text-title">For your bills</h2>
      {draft ? (
        <Form submit="Save" busy={busy} onSubmit={save}>
          <LegalFields value={draft} onChange={setDraft} tried={tried} />
          <Problem>{error}</Problem>
        </Form>
      ) : (
        <div className="flex items-start justify-between gap-3">
          {legal ? (
            <div>
              <p>{legal.legalName}</p>
              <p>{legal.address}</p>
              <p>{legal.gstin ? `GSTIN ${legal.gstin}` : 'Not registered for GST'}</p>
              <p>FSSAI {legal.fssai}</p>
            </div>
          ) : (
            <p>We need your legal name, address, GSTIN and FSSAI number.</p>
          )}
          <button
            type="button"
            className="-mt-2 min-h-touch shrink-0 px-2 text-label-lg underline underline-offset-4"
            onClick={() => {
              setTried(false);
              setDraft(draftOf(legal));
            }}
          >
            {legal ? 'Change' : 'Add'}
          </button>
        </div>
      )}
    </section>
  );
}

/** Between asking and the answer, with the team's question if there is one. */
export function Waiting({
  restaurant,
  features,
  onChange,
}: {
  restaurant: Restaurant;
  features: readonly Feature[];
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

  const place = [restaurant.name, restaurant.city].filter(Boolean).join(', ');
  const names = features.filter((f) => restaurant.dockIds.includes(f.dockId)).map((f) => f.name);

  return (
    <Page
      bar="Your request"
      title={asked ? 'We have a question' : 'We have your request'}
      lead={asked ? place : `${place}. We read it ourselves and email you the answer.`}
    >
      {asked && (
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
      )}
      {names.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="text-title">You asked for</h2>
          <p>{names.join(', ')}</p>
        </section>
      )}
      <Legal restaurant={restaurant} onChange={onChange} />
      <section className="flex flex-col gap-3 border-t border-outline-variant pt-4">
        <h2 className="text-title">Set up while you wait</h2>
        <p className="text-on-surface-variant">
          Add your menu, tables and staff. Guests see nothing until you are approved.
        </p>
        <Button block onClick={beginSetup}>
          Start setting up
        </Button>
      </section>
      <Button look="quiet" onClick={onChange}>
        Check for an answer
      </Button>
    </Page>
  );
}
