import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  CARD,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, PageHeader, TextArea } from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';
import {
  CHATS,
  GUESTS,
  KIND_NAMES,
  momentOf,
  nameOf,
  PATH,
  type Chat,
  type ChatView,
  type Line,
} from './model';
import { REASONS } from './reasons';

/** What guests wrote on WhatsApp. `chats/<guest>` is one chat. */
export default function ChatsScreen({ canChange, rest }: ScreenProps) {
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. What you see may be old.</NeedsInternet>
      {rest === '' ? <Chats /> : <OneChat key={rest} customerId={rest} canChange={canChange} />}
    </div>
  );
}

const noText = 'Something that is not text';

function Chats() {
  const { data, error, reload } = useServer<{ chats: Chat[]; more: boolean }>(`${PATH}/chats`, {
    live: true,
  });
  if (!data) return <Waiting error={error} reload={reload} what="the replies" />;
  if (data.chats.length === 0) {
    return (
      <Empty title="Nobody has written yet">
        When a guest answers one of your messages on WhatsApp, you read it here.
      </Empty>
    );
  }
  return (
    <>
      <ul aria-label="Replies" className={CARD}>
        {data.chats.map((one) => (
          <li key={one.customerId}>
            <a href={`${CHATS}/${one.customerId}`} className={`${ROW} justify-between`}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-label-lg">{nameOf(one)}</span>
                <span className="truncate text-on-surface-variant">
                  {one.isStop ? 'Wants no more messages' : (one.words ?? noText)}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end">
                <span className="text-on-surface-variant">{momentOf(one.at)}</span>
                {one.unseen > 0 && (
                  <span className="text-label-lg text-primary">{one.unseen} new</span>
                )}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {data.more && <Hint>These are the newest. Older ones are in the download of your data.</Hint>}
    </>
  );
}

function OneChat({ customerId, canChange }: { customerId: string; canChange: boolean }) {
  const path = `${PATH}/chats/${encodeURIComponent(customerId)}`;
  const { data, error, reload } = useServer<ChatView>(path, { live: true });
  const end = useRef<HTMLDivElement>(null);
  const last = data?.lines.at(-1)?.id;
  const marked = useRef(new Set<string>());
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [last]);
  useEffect(() => {
    if (!data || !canChange) return;
    const replies = data.lines
      .filter((line) => line.from === 'guest' && !marked.current.has(line.id))
      .map((line) => line.id);
    if (replies.length === 0) return;
    for (const id of replies) marked.current.add(id);
    callServer(`${path}/seen`, { method: 'POST', body: { replies }, quiet: true }).catch(() => {
      for (const id of replies) marked.current.delete(id);
    });
  }, [data, canChange, path]);
  if (!data) {
    return (
      <>
        <PageHeader back={CHATS} title="Reply" />
        {error?.status === 404 ? (
          <Empty title="This chat is not there">The guest may have been deleted.</Empty>
        ) : (
          <Waiting error={error} reload={reload} what="the chat" />
        )}
      </>
    );
  }
  return (
    <>
      <PageHeader back={CHATS} title={nameOf(data)} />
      <ol aria-label="Chat" className="flex flex-col gap-3">
        {data.lines.map((line) => (
          <ChatLine key={line.id} line={line} />
        ))}
      </ol>
      {data.until === null ? (
        <p role="status" className="text-on-surface-variant">
          WhatsApp takes an answer only for a day after the guest wrote, and none after they said
          stop.
        </p>
      ) : (
        <AnswerForm path={path} until={data.until} canChange={canChange} reload={reload} />
      )}
      {data.guestId !== null && (
        <a
          href={`${GUESTS}/${data.guestId}`}
          className="flex min-h-touch items-center text-primary underline"
        >
          About this guest
        </a>
      )}
      <div ref={end} />
    </>
  );
}

function ChatLine({ line }: { line: Line }) {
  const at = momentOf(line.at);
  if (line.from === 'server' || (line.from === 'guest' && (line.kind === 'start' || line.isStop))) {
    const words =
      line.from === 'server'
        ? `${KIND_NAMES[line.kind]} sent by itself`
        : line.isStop
          ? 'The guest wants no more messages'
          : 'The guest opened the chat';
    return (
      <li className="text-center text-on-surface-variant">
        {words}, {at}
      </li>
    );
  }
  const ours = line.from === 'staff';
  const state = !ours || line.state === 'sent' ? '' : line.state === 'open' ? ', on its way' : '';
  return (
    <li className={`flex flex-col gap-1 ${ours ? 'items-end' : 'items-start'}`}>
      <span className="sr-only">
        {!ours ? 'The guest' : line.byItself ? 'The assistant' : 'You'}
      </span>
      <p
        className={`max-w-[85%] rounded px-4 py-2 break-words whitespace-pre-line ${ours ? 'bg-surface-high' : 'panel'}`}
      >
        {line.words ?? noText}
      </p>
      <span className={ours && line.state === 'failed' ? 'text-error' : 'text-on-surface-variant'}>
        {ours && line.byItself ? 'Answered by itself, ' : ''}
        {at}
        {state}
        {ours && line.state === 'failed' ? ', it may not have gone' : ''}
      </span>
    </li>
  );
}

function AnswerForm({
  path,
  until,
  canChange,
  reload,
}: {
  path: string;
  until: string;
  canChange: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const { run, busy } = useWork(REASONS);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [words, setWords] = useState('');
  const [problem, setProblem] = useState<string>();
  const off = !canChange || !online || busy;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setProblem(undefined);
          await callServer(`${path}/answers`, {
            ...{ method: 'POST', body: { id, words: words.trim() } },
            // WhatsApp has to answer too.
            timeoutMs: 25_000,
          });
          setWords('');
          setId(crypto.randomUUID());
          reload();
        }, setProblem);
      }}
    >
      <TextArea
        label="Your answer"
        hint={`It goes with your restaurant’s name on it. Possible until ${momentOf(until)}.`}
        rows={3}
        maxLength={1000}
        value={words}
        disabled={off}
        onChange={(e) => {
          setWords(e.target.value);
          setId(crypto.randomUUID());
        }}
      />
      <Problem text={problem} />
      <Button type="submit" busy={busy} disabled={off || words.trim() === ''}>
        Send
      </Button>
    </form>
  );
}
