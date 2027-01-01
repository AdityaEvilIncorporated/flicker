import { Button, Chip, Dialog, Empty, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { Panel, Ready } from '../parts';
import type { Message } from '../types';
import { dayAndTime } from '../words';

const ABOUT: Record<Message['about'], string> = {
  contact: 'Contact page',
  demo: 'Wants a demo',
  pricing: 'Asks about pricing',
  help: 'Needs help',
};

/** To answer with one tap, from a number or address that nobody has checked. */
const linkFor = (reach: string) =>
  reach.includes('@')
    ? `mailto:${encodeURIComponent(reach)}`
    : `tel:${reach.replace(/[^+\d]/g, '')}`;

/** What people wrote in the forms of the public site. */
export function Messages() {
  const page = useLoad<{ messages: Message[] }>('messages');
  return (
    <Ready from={page}>
      {({ messages }) =>
        messages.length === 0 ? (
          <Empty title="No messages">What people write on the public site appears here.</Empty>
        ) : (
          <Panel>
            <ul className="divide-y divide-outline-variant">
              {messages.map((m) => (
                <Item key={m.id} message={m} onDone={page.reload} />
              ))}
            </ul>
          </Panel>
        )
      }
    </Ready>
  );
}

function Item({ message: m, onDone }: { message: Message; onDone: () => void }) {
  const { busy, run } = useChange();
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const send = (what: 'done' | 'delete', words: string) =>
    run(`messages/${m.id}/${what}`).then(
      () => {
        setAsking(false);
        toast(words);
        onDone();
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <li className="flex flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-title wrap-anywhere">
          {[m.name, m.restaurant].filter(Boolean).join(', ')}
        </h2>
        {m.doneAt === null ? (
          <Chip status="newOrder" label="New" />
        ) : (
          <Chip status="paid" label="Answered" />
        )}
      </div>
      <p className="text-caption text-on-surface-variant">
        {ABOUT[m.about]} · {dayAndTime(m.createdAt)}
      </p>
      {m.message && <p className="whitespace-pre-line wrap-anywhere">{m.message}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a
          href={linkFor(m.reach)}
          className="inline-flex min-h-touch items-center text-label-lg wrap-anywhere text-primary underline underline-offset-4"
        >
          {m.reach}
        </a>
        <span className="ml-auto flex gap-2">
          {m.doneAt === null && (
            <Button
              look="secondary"
              busy={busy}
              onClick={() => void send('done', 'Marked as answered')}
            >
              Answered
            </Button>
          )}
          <Button look="quiet" disabled={busy} onClick={() => setAsking(true)}>
            Delete
          </Button>
        </span>
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Delete this message?"
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button look="danger" busy={busy} onClick={() => void send('delete', 'Deleted')}>
              Delete
            </Button>
          </>
        }
      >
        <p>It cannot be brought back.</p>
      </Dialog>
    </li>
  );
}
