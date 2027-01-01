import { refusalOf, rupees } from '@flicker/dock-sdk/counter';
import { callServer, ServerError, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Field, Loading, TextArea } from '@flicker/ui';
import { useEffect, useState } from 'react';
import type { EventState } from '../../rules';
import type { VersionView } from '../model';
import { Pair, Quote } from '../Quote';
import { dayText, guestsText, minuteText, whenText } from '../words';

interface Page {
  readonly restaurant: string;
  readonly mayAnswer: boolean;
  readonly state: EventState;
  readonly quote: VersionView;
  readonly agreed: {
    readonly number: number;
    readonly totalPaise: number;
    readonly at: string;
  } | null;
  readonly askedAt: string | null;
  readonly paidPaise: number;
  readonly leftPaise: number;
}

/** `quote/<restaurant's code>/<event's code>`: what the customer was sent. */
export default function QuoteScreen({ rest }: ScreenProps) {
  const [place = '', event = ''] = rest.split('/');
  return <Loaded key={rest} place={place} event={event} />;
}

function Loaded({ place, event }: { place: string; event: string }) {
  const path = `/api/public/${encodeURIComponent(place)}/docks/catering/events/${encodeURIComponent(event)}`;
  const { data, error, reload } = useServer<Page>(path);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  // Back from a chat with the restaurant: there may be a newer quote.
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [reload]);
  if (error?.status === 404) {
    return <Empty title="This quote is not here">Ask the restaurant for a new link.</Empty>;
  }
  if (error?.status === 403) {
    return <Empty title="Quotes cannot be opened now">Ask the restaurant.</Empty>;
  }
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load the quote"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  /** A visit is opened only now, because the customer does something. */
  const answer = async (what: 'agree' | 'change', body: object) => {
    const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
      ...{ method: 'POST', body: { code: place }, quiet: true },
    });
    await callServer(`/api/visits/${encodeURIComponent(visitId)}/docks/catering/${what}`, {
      ...{ method: 'POST', body: { ...body, event, versionId: data.quote.id }, quiet: true },
    });
    reload({ background: true });
  };
  return <Shown page={data} answer={answer} reload={() => reload({ background: true })} />;
}

function Shown({
  page,
  answer,
  reload,
}: {
  page: Page;
  answer: (what: 'agree' | 'change', body: object) => Promise<void>;
  reload: () => void;
}) {
  const { quote, state, agreed } = page;
  // Kept here, because a newer quote brings a fresh form, and why it changed must still be said.
  const [problem, setProblem] = useState<string>();
  const isAgreed = state === 'agreed' || state === 'over';
  const isOpen = state === 'waiting' || state === 'asked';
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-5">
      <header>
        <p className="break-words text-on-surface-variant">{page.restaurant}</p>
        <h1 className="text-headline break-words">{quote.title}</h1>
      </header>
      <Standing page={page} />
      <section aria-label="When and where" className="panel p-4">
        <p className="text-title">
          {dayText(quote.day)}, {minuteText(quote.minute)}
        </p>
        <p>{guestsText(quote.guests)}</p>
        <p className="break-words whitespace-pre-line">{quote.place}</p>
      </section>
      <Quote quote={quote} label="Quote" />
      {(agreed !== null || page.paidPaise > 0) && (
        <section aria-label="Payments" className="panel flex flex-col gap-1 px-4 py-3">
          <Pair name="Paid so far" value={rupees(page.paidPaise)} />
          {state !== 'cancelled' && page.leftPaise >= 0 && (
            <Pair strong name="Left to pay" value={rupees(page.leftPaise)} />
          )}
        </section>
      )}
      {isOpen &&
        (page.mayAnswer ? (
          <Answer key={quote.id} {...{ page, answer, reload, problem, setProblem }} />
        ) : (
          <p>To agree or to change something, ask the restaurant.</p>
        ))}
      {isAgreed && (
        <p className="text-on-surface-variant">
          To change something, ask the restaurant. They send you a new quote, and this one counts
          until you agree to it.
        </p>
      )}
    </div>
  );
}

/** How it stands, in a sentence. */
function Standing({ page }: { page: Page }) {
  const { state, agreed, quote, askedAt } = page;
  const say =
    state === 'cancelled'
      ? 'This event is cancelled.'
      : state === 'expired'
        ? `This quote ended on ${dayText(quote.validUntil)}. Ask the restaurant for a new one.`
        : (state === 'agreed' || state === 'over') && agreed !== null
          ? `You agreed on ${whenText(agreed.at)}.`
          : state === 'asked' && askedAt !== null
            ? `You asked for a change on ${whenText(askedAt)}. The restaurant will send a new quote.`
            : undefined;
  return (
    <>
      {say !== undefined && (
        <p role="status" className="text-title">
          {say}
        </p>
      )}
      {agreed !== null && agreed.number !== quote.number && state !== 'cancelled' && (
        <p className="rounded bg-secondary-container p-3 text-on-secondary-container">
          This is a changed quote. What you agreed to on {whenText(agreed.at)}, for{' '}
          {rupees(agreed.totalPaise)}, counts until you agree to this one.
        </p>
      )}
    </>
  );
}

const REASONS: Readonly<Record<string, string>> = {
  already_agreed: 'This quote was agreed to already.',
  asked_enough: 'You have asked for several changes. Call the restaurant.',
  cancelled: 'This event was cancelled meanwhile.',
  expired: 'This quote has ended. Ask the restaurant for a new one.',
  newer_version: 'The restaurant sent a newer quote meanwhile. Look at it again.',
};
function sayProblem(error: unknown): string {
  const reason = refusalOf(error)?.reason;
  if (reason !== undefined) return REASONS[reason] ?? 'That did not go through.';
  return error instanceof ServerError && error.status === 429
    ? 'Too many tries. Wait a moment, then try again.'
    : 'That did not go through. Check your internet and try again.';
}

function Answer({
  page,
  answer,
  reload,
  problem,
  setProblem,
}: {
  page: Page;
  answer: (what: 'agree' | 'change', body: object) => Promise<void>;
  reload: () => void;
  problem: string | undefined;
  setProblem: (problem: string | undefined) => void;
}) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [isAsking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ids] = useState(() => ({ agree: crypto.randomUUID(), change: crypto.randomUUID() }));
  const send = (what: 'agree' | 'change') => {
    setBusy(true);
    setProblem(undefined);
    const body = {
      id: ids[what],
      name: name.trim(),
      ...(what === 'change' ? { text: text.trim() } : {}),
    };
    answer(what, body)
      .then(
        () => setAsking(false),
        (error: unknown) => {
          setProblem(sayProblem(error));
          if (refusalOf(error) !== undefined) reload();
        },
      )
      .finally(() => setBusy(false));
  };
  const isMissing = name.trim() === '' || (isAsking && text.trim() === '');
  // Somebody who asked once waits for the answer, and can still agree to what is here.
  const mayAsk = page.state === 'waiting';
  return (
    <form
      aria-label="Your answer"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isMissing) send(isAsking ? 'change' : 'agree');
      }}
    >
      <Field
        label="Your name"
        hint="It is kept with your answer and the time."
        autoComplete="name"
        maxLength={120}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {isAsking && (
        <TextArea
          label="What should be different?"
          rows={4}
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {problem !== undefined && (
        <p role="alert" className="rounded bg-error-container p-3 text-on-error-container">
          {problem}
        </p>
      )}
      <Button type="submit" block busy={busy} disabled={isMissing}>
        {isAsking ? 'Ask for this change' : `Agree to ${rupees(page.quote.totalPaise)}`}
      </Button>
      {(mayAsk || isAsking) && (
        <Button look="secondary" block disabled={busy} onClick={() => setAsking(!isAsking)}>
          {isAsking ? 'Back to the quote' : 'Ask for a change'}
        </Button>
      )}
    </form>
  );
}
