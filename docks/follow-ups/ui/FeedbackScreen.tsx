import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { CARD, Hint, NeedsInternet, useWork, Waiting } from '@flicker/dock-sdk/counter';
import { Button, Empty, Select, Tabs } from '@flicker/ui';
import { useState } from 'react';
import { RATINGS } from './look';
import { dayOf, GUESTS, KIND_LIST, KIND_NAMES, nameOf, PATH, type Result } from './model';
import { REASONS } from './reasons';

/** What guests said in private, and what came of the messages. */
export default function FeedbackScreen({ canChange }: ScreenProps) {
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. What you see may be old.</NeedsInternet>
      <Tabs
        label="Feedback and results"
        tabs={[
          { id: 'feedback', label: 'Feedback', content: <Feedback canChange={canChange} /> },
          { id: 'results', label: 'Results', content: <Results /> },
        ]}
      />
    </div>
  );
}

interface One {
  readonly id: string;
  readonly guestId: string;
  readonly name: string | null;
  readonly rating: number;
  readonly comment: string | null;
  readonly at: string;
  readonly seen: boolean;
}

function Feedback({ canChange }: { canChange: boolean }) {
  const [limit, setLimit] = useState(30);
  const { data, error, reload } = useServer<{
    feedback: One[];
    ratings: number[];
    unseen: number;
    next: string | null;
  }>(`${PATH}/feedback?limit=${limit}`, { live: true });
  const online = useOnline();
  const { run, busy } = useWork(REASONS);
  if (!data) return <Waiting error={error} reload={reload} what="the feedback" />;
  if (data.feedback.length === 0) {
    return (
      <Empty title="No feedback yet">
        Every message has a link where the guest can tell you how it was. Only you and your managers
        see it.
      </Empty>
    );
  }
  const all = data.ratings.reduce((a, b) => a + b, 0);
  const seen = (id: string) =>
    void run(async () => {
      await callServer(`${PATH}/feedback/${id}/seen`, { method: 'POST', body: {} });
      reload();
    });
  return (
    <div className="flex flex-col gap-4 pt-4">
      <dl aria-label="All answers" className={CARD}>
        {RATINGS.map((words, i) => ({ words, n: data.ratings[i] ?? 0 }))
          .reverse()
          .map(({ words, n }) => (
            <div key={words} className="relative flex justify-between px-4 py-2">
              <span
                aria-hidden
                className="absolute inset-y-1 left-0 rounded-r-sm bg-surface-high"
                style={{ width: `${(n / all) * 100}%` }}
              />
              <dt className="relative">{words}</dt>
              <dd className="relative text-label-lg">{n}</dd>
            </div>
          ))}
      </dl>
      <ul aria-label="Feedback" className={CARD}>
        {data.feedback.map((one) => (
          <li key={one.id} className="flex flex-col gap-1 px-4 py-3">
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-label-lg">{RATINGS[one.rating - 1]}</span>
              <span className="shrink-0 text-on-surface-variant">{dayOf(one.at)}</span>
            </span>
            {one.comment !== null && (
              <p className="break-words whitespace-pre-line">{one.comment}</p>
            )}
            <span className="flex flex-wrap items-center justify-between gap-2">
              <a
                href={`${GUESTS}/${one.guestId}`}
                className="flex min-h-touch items-center text-primary underline"
              >
                {nameOf(one)}
              </a>
              {!one.seen && canChange && (
                <Button
                  look="quiet"
                  disabled={busy || !online}
                  aria-label={`Mark as read: ${nameOf(one)}`}
                  onClick={() => seen(one.id)}
                >
                  Mark as read
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {data.next !== null && limit < 200 && (
        <Button look="secondary" onClick={() => setLimit(200)}>
          Show more
        </Button>
      )}
      {data.next !== null && limit === 200 && (
        <Hint>These are the newest 200. All of them are in the download of your data.</Hint>
      )}
    </div>
  );
}

const TIMES = [
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 3 months' },
  { value: '365', label: 'Last year' },
] as const;

function Results() {
  const [days, setDays] = useState<(typeof TIMES)[number]['value']>('30');
  const { data, error, reload } = useServer<{ results: Result[] }>(`${PATH}/results?days=${days}`, {
    live: true,
  });
  return (
    <div className="flex flex-col gap-4 pt-4">
      <Select label="Time" value={days} options={TIMES} onChange={setDays} />
      {!data ? (
        <Waiting error={error} reload={reload} what="the results" />
      ) : (
        <>
          <ul aria-label="What came of the messages" className={CARD}>
            {[...KIND_LIST, 'offer' as const]
              .flatMap((kind) => data.results.filter((r) => r.kind === kind))
              .map((r) => (
                <li key={r.kind} className="px-4 py-3">
                  <p className="text-label-lg">{KIND_NAMES[r.kind]}</p>
                  <p className="text-on-surface-variant">
                    {r.sent === 0
                      ? 'None sent'
                      : `${r.sent} sent, ${r.cameBack} came back, ${r.answered} answered, ${r.stopped} stopped`}
                  </p>
                </li>
              ))}
          </ul>
          <Hint>
            Came back means a visit on a later day, within 30 days. They may have come without the
            message too.
          </Hint>
        </>
      )}
    </div>
  );
}
