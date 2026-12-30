import type { LegalDetails } from '@flicker/station/legal/check';
import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, useToast } from '@flicker/ui';
import { useState } from 'react';
import { Failure, Page, useSend, Waiting } from '../base/parts';
import { detailsOf, draftOf, LegalFields } from './LegalFields';

interface Answer {
  readonly legal: LegalDetails | null;
}

/** Settings, legal details. For the owner alone. */
export function LegalPage() {
  const { data, error, reload } = useServer<Answer>('/api/legal');
  return (
    <Page>
      <h2 className="text-headline">Legal details</h2>
      {data ? <Form details={data.legal} /> : <Waiting error={error} retry={reload} />}
    </Page>
  );
}

function Form({ details }: { details: LegalDetails | null }) {
  const [draft, setDraft] = useState(() => draftOf(details));
  const [tried, setTried] = useState(false);
  const { busy, error, send } = useSend();
  const toast = useToast();
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        const body = detailsOf(draft);
        if (body === undefined) return;
        void send(async () => {
          const saved = await callServer<Answer>('/api/legal', { method: 'PUT', body });
          setDraft(draftOf(saved.legal));
          toast('Saved');
        });
      }}
    >
      <LegalFields value={draft} onChange={setDraft} tried={tried} />
      <Failure>{error}</Failure>
      <Button type="submit" busy={busy} block>
        Save
      </Button>
    </form>
  );
}
