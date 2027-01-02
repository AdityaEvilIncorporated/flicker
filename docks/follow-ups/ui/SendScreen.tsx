import {
  callServer,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  CARD,
  dinerAddress,
  Hint,
  NeedsInternet,
  Problem,
  refusalOf,
  ROW,
  useWork,
  Waiting,
  whatsAppLink,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, Loading, Sheet, useToast } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SentGift } from '../gift';
import { pageAddress, wholeMessage } from '../rules';
import { KIND_NAMES, minuteText, nameOf, PATH, SETUP, type DueMessage, type Queue } from './model';
import { REASONS } from './reasons';

/** Who to write to now. Staff press Send in WhatsApp themselves. */
export default function SendScreen({ canChange, canFinish }: ScreenProps) {
  const { data, error, reload } = useServer<Queue>(`${PATH}/queue`, { live: true });
  const { can } = useSignedIn();
  const online = useOnline();
  const [chosen, setChosen] = useState<DueMessage>();
  const close = () => {
    setChosen(undefined);
    reload();
  };
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. Messages need a connection.</NeedsInternet>
      {!data ? (
        <Waiting error={error} reload={reload} what="the messages" />
      ) : (
        <>
          {data.open.length > 0 && (
            <section aria-labelledby="open" className="flex flex-col gap-2">
              <h2 id="open" className="text-title">
                Did these go?
              </h2>
              <ul className={CARD}>
                {data.open.map((one) => (
                  <OpenRow
                    key={one.messageId}
                    message={one}
                    off={!canFinish || !online}
                    reload={reload}
                  />
                ))}
              </ul>
            </section>
          )}
          {!data.active ? (
            <Empty
              title="No message is switched on"
              action={
                can('docks.manage') && (
                  <Button onClick={() => (window.location.hash = SETUP)}>Choose messages</Button>
                )
              }
            >
              {can('docks.manage')
                ? 'Thank guests after a visit, bring back those who stayed away, or wish them on their birthday.'
                : 'A manager can choose them in Messages to guests.'}
            </Empty>
          ) : data.due.length === 0 ? (
            <Empty title="Nobody to write to now">
              Guests who agreed to messages appear here when one is due.
            </Empty>
          ) : (
            <>
              {data.way === 'automatic' ? (
                <Hint>These go by themselves. You can also send one yourself.</Hint>
              ) : null}
              {data.quiet && (
                <p role="status" className="text-on-surface-variant">
                  Messages can be sent again from {minuteText(data.fromMinute)}.
                </p>
              )}
              <ul aria-label="Messages to send" className={CARD}>
                {data.due.map((one) => (
                  <li key={one.guestId}>
                    <button
                      type="button"
                      className={`${ROW} disabled:opacity-60`}
                      disabled={!canChange || !online || data.quiet}
                      onClick={() => setChosen(one)}
                    >
                      <span className="flex min-w-0 grow flex-col">
                        <span className="truncate text-label-lg">{nameOf(one)}</span>
                        <span className="text-on-surface-variant">{KIND_NAMES[one.kind]}</span>
                      </span>
                      <ChevronRight aria-hidden className="size-5 shrink-0" />
                    </button>
                  </li>
                ))}
              </ul>
              {data.more && <Hint>More guests follow once these are done.</Hint>}
            </>
          )}
        </>
      )}
      {chosen && <SendSheet message={chosen} onClose={close} />}
    </div>
  );
}

/** One that was opened in WhatsApp before, and nobody said whether it went. */
function OpenRow({
  message,
  off,
  reload,
}: {
  message: Queue['open'][number];
  off: boolean;
  reload: () => void;
}) {
  const { run, busy } = useWork(REASONS);
  const say = (sent: boolean) =>
    void run(async () => {
      await decide(message.messageId, sent);
      reload();
    });
  return (
    <li className={`${ROW} flex-wrap`}>
      <span className="flex min-w-0 grow flex-col">
        <span className="truncate text-label-lg">{nameOf(message)}</span>
        <span className="text-on-surface-variant">{KIND_NAMES[message.kind]}</span>
      </span>
      <span className="flex gap-2">
        <Button
          look="secondary"
          disabled={off || busy}
          aria-label={`Not sent to ${nameOf(message)}`}
          onClick={() => say(false)}
        >
          Not sent
        </Button>
        <Button
          look="secondary"
          disabled={off || busy}
          aria-label={`Sent to ${nameOf(message)}`}
          onClick={() => say(true)}
        >
          Sent
        </Button>
      </span>
    </li>
  );
}

const decide = (messageId: string, sent: boolean) =>
  callServer(`${PATH}/messages/${messageId}/done`, { method: 'POST', body: { sent } });

interface Opened {
  readonly messageId: string;
  readonly href: string;
  readonly text: string;
}

/** The message as it will go, and then whether it went. Only whoever pressed Send knows that. */
function SendSheet({ message, onClose }: { message: DueMessage; onClose: () => void }) {
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [opened, setOpened] = useState<Opened>();
  const [inWhatsApp, setInWhatsApp] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** It can never go now, so there is nothing to skip either. */
  const [over, setOver] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { guestId, kind, about } = message;

  useEffect(() => {
    void run(
      async () => {
        setProblem(undefined);
        const answer = await callServer<{
          messageId: string;
          phone: string;
          name: string | null;
          words: string;
          gift: SentGift | null;
          link: { place: string; guest: string };
        }>(`${PATH}/messages`, { method: 'POST', body: { id, guestId, kind, about } });
        const { place, guest } = answer.link;
        const { restaurant } = await callServer<{ restaurant: { name: string } }>(
          `/api/public/${place}`,
        );
        const text = wholeMessage(answer.words, {
          name: answer.name,
          restaurant: restaurant.name,
          gift: answer.gift,
          page: pageAddress(dinerAddress(window.location), place, guest),
        });
        setOpened({
          messageId: answer.messageId,
          text,
          href: whatsAppLink(answer.phone, text),
        });
      },
      (words, error) => {
        setProblem(words);
        setOver(refusalOf(error) !== undefined);
      },
    );
    // Once for each attempt: `run` is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  /** Closed without opening WhatsApp: it is as if nobody had looked. */
  const leave = () => {
    if (opened && !inWhatsApp) {
      void decide(opened.messageId, false).then(onClose, onClose);
    } else onClose();
  };
  const say = (sent: boolean) =>
    void run(async () => {
      if (!opened) return;
      setProblem(undefined);
      await decide(opened.messageId, sent);
      if (sent) toast('Noted as sent');
      onClose();
    }, setProblem);
  const skip = () =>
    void run(async () => {
      if (!opened) return;
      setProblem(undefined);
      await decide(opened.messageId, false);
      const body = { id: crypto.randomUUID(), guestId, kind, about };
      await callServer(`${PATH}/messages/skip`, { method: 'POST', body });
      onClose();
    }, setProblem);

  return (
    <Sheet
      open
      onClose={leave}
      title={inWhatsApp ? 'Did it go?' : `${KIND_NAMES[kind]}: ${nameOf(message)}`}
    >
      <div className="flex flex-col gap-4">
        <Problem text={problem} />
        {!opened ? (
          problem === undefined ? (
            <Loading />
          ) : (
            !over && <Button onClick={() => setAttempt(attempt + 1)}>Try again</Button>
          )
        ) : inWhatsApp ? (
          <>
            <p>It goes only when you press Send in WhatsApp.</p>
            <div className="flex gap-2">
              <Button look="secondary" className="grow" disabled={busy} onClick={() => say(false)}>
                Not sent
              </Button>
              <Button className="grow" busy={busy} onClick={() => say(true)}>
                Sent
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="rounded bg-surface-mid p-4 break-words whitespace-pre-line">
              {opened.text}
            </p>
            <a
              href={opened.href}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-touch items-center justify-center rounded bg-primary px-4 text-label-lg text-on-primary"
              onClick={() => setInWhatsApp(true)}
            >
              Open WhatsApp
            </a>
            <Button look="quiet" disabled={busy} onClick={skip}>
              Do not send this one
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
