import { callServer, ServerError, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading, Select, TextArea } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { dayText, type SentGift } from '../../gift';
import { RATINGS } from '../look';
import { DAYS, isDay, MONTHS } from '../model';

interface Answer {
  readonly restaurant: string;
  readonly mayAnswer: boolean;
  readonly gettingMessages: boolean;
  readonly mayAddBirthday: boolean;
  readonly answeredToday: boolean;
  readonly reviewUrl: string | null;
  readonly gifts: readonly SentGift[];
}

/** `you/<restaurant's code>/<guest's code>`: the link in every message. */
export default function YouScreen({ rest }: ScreenProps) {
  const [place = '', guest = ''] = rest.split('/');
  const path = `/api/public/${encodeURIComponent(place)}/docks/follow-ups/guests/${encodeURIComponent(guest)}`;
  const { data, error, reload } = useServer<Answer>(path);
  useEffect(() => {
    if (data) document.title = data.restaurant;
  }, [data]);
  if (error?.status === 404) {
    return <Empty title="This page is not here">Ask at the restaurant.</Empty>;
  }
  if (error?.status === 403) {
    return (
      <Empty title="This restaurant sends no messages now">
        To be taken off its list for good, tell the staff.
      </Empty>
    );
  }
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load this page"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  /** A visit is opened only now, because the guest does something. */
  const send = async (
    what: 'feedback' | 'birthday' | 'stop',
    body: { id: string; birthday?: string },
  ) => {
    const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
      method: 'POST',
      body: { code: place },
      quiet: true,
    });
    await callServer(`/api/visits/${encodeURIComponent(visitId)}/docks/follow-ups/${what}`, {
      method: 'POST',
      body: { ...body, guest },
      quiet: true,
    });
  };
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-8">
      <h1 className="break-words text-headline">{data.restaurant}</h1>
      {data.gifts.length > 0 && (
        <section aria-labelledby="gifts" className="flex flex-col gap-2">
          <h2 id="gifts" className="text-title">
            For you
          </h2>
          <ul className="panel-rows divide-y divide-outline-variant">
            {data.gifts.map(({ words, code, lastDay }) => (
              <li key={code} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="flex min-w-0 flex-col">
                  <span className="break-words text-label-lg">{words}</span>
                  <span className="text-on-surface-variant">
                    Until {dayText(lastDay)}. Works once.
                  </span>
                </span>
                <span className="shrink-0 font-mono text-title">{code}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(data.mayAnswer || data.answeredToday) && (
        <Feedback given={data.answeredToday} send={(body) => send('feedback', body)} />
      )}
      {data.mayAddBirthday && data.mayAnswer && (
        <Birthday save={(birthday) => send('birthday', { id: crypto.randomUUID(), birthday })} />
      )}
      {/* The same for everybody, before and after an answer, whatever the answer is. */}
      {data.reviewUrl !== null && (
        <p>
          You can also{' '}
          <a
            href={data.reviewUrl}
            target="_blank"
            rel="noreferrer nofollow"
            className="text-primary underline"
          >
            write a public review
          </a>
          .
        </p>
      )}
      <Messages on={data.gettingMessages} stop={() => send('stop', { id: crypto.randomUUID() })} />
    </div>
  );
}

const problemText = (error: unknown) =>
  error instanceof ServerError && error.status === 429
    ? 'Too many tries. Wait a moment, then try again.'
    : 'That did not go through. Check your internet and try again.';

function Feedback({
  given,
  send,
}: {
  given: boolean;
  send: (body: { id: string; rating: number; comment?: string }) => Promise<void>;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [rating, setRating] = useState<number>();
  const [comment, setComment] = useState('');
  const [state, setState] = useState<'open' | 'busy' | 'done'>(given ? 'done' : 'open');
  const [problem, setProblem] = useState<string>();
  if (state === 'done') {
    return (
      <div role="status" className="flex flex-col gap-1">
        <h2 className="text-title">Thank you for telling us</h2>
        <p className="text-on-surface-variant">Only the owner and the managers read it.</p>
      </div>
    );
  }
  const submit = () => {
    if (rating === undefined) return;
    setState('busy');
    setProblem(undefined);
    send({ id, rating, ...(comment.trim() === '' ? {} : { comment: comment.trim() }) }).then(
      () => setState('done'),
      (error: unknown) => {
        // Said today already, on this phone or another.
        if (error instanceof ServerError && error.status === 409) return setState('done');
        setState('open');
        setProblem(problemText(error));
      },
    );
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-2 text-title">How was it?</legend>
        <div className="panel-rows divide-y divide-outline-variant">
          {RATINGS.map((words, i) => (
            <label
              key={words}
              className="flex min-h-touch cursor-pointer items-center gap-3 px-4 py-2 has-checked:text-label-lg"
            >
              <input
                type="radio"
                name="rating"
                value={i + 1}
                checked={rating === i + 1}
                onChange={() => setRating(i + 1)}
                className="size-5 accent-primary"
              />
              {words}
            </label>
          )).reverse()}
        </div>
      </fieldset>
      <TextArea
        label="Anything we should know?"
        hint="Only the owner and the managers read it."
        rows={3}
        maxLength={1000}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      {problem !== undefined && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
      <Button type="submit" busy={state === 'busy'} disabled={rating === undefined}>
        Send to the restaurant
      </Button>
    </form>
  );
}

/** Optional, and without the year. Shown only while the restaurant does not know it. */
function Birthday({ save }: { save: (birthday: string) => Promise<void> }) {
  const [month, setMonth] = useState('01');
  const [day, setDay] = useState('01');
  const [state, setState] = useState<'open' | 'busy' | 'done'>('open');
  const [problem, setProblem] = useState<string>();
  if (state === 'done') return <p role="status">Your birthday is saved.</p>;
  const ok = isDay(month, day);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setState('busy');
        setProblem(undefined);
        save(`${month}-${day}`).then(
          () => setState('done'),
          (error: unknown) => {
            setState('open');
            setProblem(
              error instanceof ServerError && error.status === 409
                ? 'We have a birthday for you already. To change it, tell the staff.'
                : problemText(error),
            );
          },
        );
      }}
    >
      <h2 className="text-title">When is your birthday?</h2>
      <p className="text-on-surface-variant">Only if you like. We do not ask for the year.</p>
      <div className="grid grid-cols-2 gap-3">
        <Select label="Day" value={day} options={DAYS} onChange={setDay} />
        <Select label="Month" value={month} options={MONTHS} onChange={setMonth} />
      </div>
      {(problem !== undefined || !ok) && (
        <p role="alert" className="text-error">
          {ok ? problem : 'There is no such day.'}
        </p>
      )}
      <Button type="submit" look="secondary" busy={state === 'busy'} disabled={!ok}>
        Save birthday
      </Button>
    </form>
  );
}

function Messages({ on, stop }: { on: boolean; stop: () => Promise<void> }) {
  const [state, setState] = useState<'on' | 'busy' | 'off'>(on ? 'on' : 'off');
  const [problem, setProblem] = useState<string>();
  if (state === 'off') {
    return (
      <div role="status" className="flex flex-col gap-1">
        <h2 className="text-title">You get no messages from us</h2>
        <p className="text-on-surface-variant">If you want them again, tell the staff.</p>
      </div>
    );
  }
  return (
    <section aria-labelledby="messages" className="flex flex-col items-start gap-2">
      <h2 id="messages" className="text-title">
        Messages on WhatsApp
      </h2>
      <p className="text-on-surface-variant">
        One tap, and this restaurant sends you nothing more.
      </p>
      {problem !== undefined && (
        <p role="alert" className="text-error">
          {problem}
        </p>
      )}
      <Button
        look="secondary"
        busy={state === 'busy'}
        onClick={() => {
          setState('busy');
          setProblem(undefined);
          stop().then(
            () => setState('off'),
            (error: unknown) => {
              setState('on');
              setProblem(problemText(error));
            },
          );
        }}
      >
        Stop messages
      </Button>
    </section>
  );
}
