import { copyText, dinerAddress, whatsAppLink } from '@flicker/dock-sdk/counter';
import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Loading, QrDisplay, Sheet, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { messageOf, pageAddress } from '../rules';
import { Hint, post, Problem, useWork } from './common';

interface Link {
  readonly place: string;
  readonly event: string;
  readonly phone: string | null;
  readonly title: string;
}

/** The customer's page: on WhatsApp, copied, or scanned across the table. */
export function SendSheet({
  eventId,
  name,
  onClose,
}: {
  eventId: string;
  name: string | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const { run, problem } = useWork();
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<{ page: string; text: string; phone: string | null }>();
  useEffect(() => {
    void run(async () => {
      const link = await post<Link>(`/events/${eventId}/link`, {});
      const { restaurant } = await callServer<{ restaurant: { name: string } }>(
        `/api/public/${link.place}`,
      );
      const page = pageAddress(dinerAddress(window.location), link.place, link.event);
      const text = messageOf({ name, title: link.title, restaurant: restaurant.name, page });
      setReady({ page, text, phone: link.phone });
    });
    // Once for each attempt: `run` is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  return (
    <Sheet open onClose={onClose} title="The customer’s page">
      <div className="flex flex-col gap-4">
        {ready === undefined ? (
          problem === undefined ? (
            <Loading />
          ) : (
            <>
              <Problem text={problem} />
              <Button onClick={() => setAttempt(attempt + 1)}>Try again</Button>
            </>
          )
        ) : (
          <>
            <Hint>
              They can agree there or ask for a change. The link always shows the newest quote that
              you sent. Whoever has it can open it.
            </Hint>
            {ready.phone !== null && (
              <a
                href={whatsAppLink(ready.phone, ready.text)}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-touch items-center justify-center rounded bg-primary px-4 text-label-lg text-on-primary"
              >
                Open WhatsApp
              </a>
            )}
            <Button
              look={ready.phone === null ? 'primary' : 'secondary'}
              onClick={() =>
                void copyText(ready.page).then((ok) =>
                  toast(ok ? 'Link copied' : 'Could not copy the link', { failed: !ok }),
                )
              }
            >
              Copy the link
            </Button>
            <QrDisplay value={ready.page} label="Code for the customer’s page" />
          </>
        )}
      </div>
    </Sheet>
  );
}
