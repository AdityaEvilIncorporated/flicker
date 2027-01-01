import { callServer, ServerError, useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { Button, cx, Field, Sheet } from '@flicker/ui';
import { Gift } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { INK, type Theme } from '../look';
import type { Answer } from './CardScreen';
import { cardAt, forgetCard, keepCard, leaveFor, pathOf, type Kept } from './mine';

interface Here {
  readonly restaurant: string;
  readonly offer: {
    readonly stampsNeeded: number;
    readonly reward: string;
    readonly theme: Theme;
  } | null;
}

/** The guest's card on a page they have open at their table, or a way to start one. */
export default function TablePart({ context }: PartProps) {
  const code = context['code'] ?? '';
  return <Ask key={code} code={code} />;
}

function Ask({ code }: { code: string }) {
  const [here, setHere] = useState<Here>();
  useEffect(() => {
    const stop = new AbortController();
    const options = { signal: stop.signal, quiet: true };
    const place = `/api/public/${encodeURIComponent(code)}`;
    void (async () => {
      try {
        // Most restaurants have no punch card, and a page must not ask for what is not there.
        const { docks } = await callServer<{ docks: readonly string[] }>(place, options);
        if (!docks.includes('punch-card')) return;
        setHere(await callServer<Here>(`${place}/docks/punch-card/here`, options));
      } catch {
        // The menu is what they came for.
      }
    })();
    return () => stop.abort();
  }, [code]);
  return here ? <Found code={code} here={here} /> : null;
}

function Found({ code, here }: { code: string; here: Here }) {
  const [kept, setKept] = useState(() => cardAt(here.restaurant));
  if (kept) {
    return (
      <Mine
        kept={kept}
        onGone={() => {
          forgetCard(kept.card);
          setKept(undefined);
        }}
      />
    );
  }
  return here.offer && <Start code={code} here={here} offer={here.offer} />;
}

const STRIP =
  'flex min-h-touch w-full items-center gap-3 rounded-lg bg-(--card) px-4 py-3 text-left active:scale-[0.98]';
/** More than this many do not fit beside the words. */
const MOST_MARKS = 10;

function Mine({ kept, onGone }: { kept: Kept; onGone: () => void }) {
  const { data, error } = useServer<Answer>(pathOf(kept));
  const gone = error?.status === 404;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  if (!data) return null;
  const { stamps, stampsNeeded, theme, rewards } = data.card;
  const [reward] = rewards;
  return (
    <button type="button" onClick={() => leaveFor(kept)} className={cx(STRIP, INK[theme])}>
      <span className="min-w-0 grow">
        <span className="block text-title">Your card</span>
        <span className="block break-words">
          {reward ? `You have earned: ${reward.words}` : `${stamps} of ${stampsNeeded} stamps`}
        </span>
      </span>
      {reward ? (
        <Gift aria-hidden className="size-6 shrink-0" />
      ) : (
        stampsNeeded <= MOST_MARKS && (
          <span aria-hidden className="grid shrink-0 grid-cols-5 gap-1">
            {Array.from({ length: stampsNeeded }, (_, i) => (
              <span
                key={i}
                className={cx(
                  'size-3 rounded-full border border-current',
                  i < stamps && 'bg-current',
                )}
              />
            ))}
          </span>
        )
      )}
    </button>
  );
}

const REASONS: Partial<Record<string, string>> = {
  VISIT_ENDED: 'Your visit here has ended. Scan the code on your table again.',
  RATE_LIMITED: 'Too many tries just now. Wait a minute, then try again.',
  CONFLICT: 'No new cards are given now.',
};

function Start({
  code,
  here,
  offer,
}: {
  code: string;
  here: Here;
  offer: NonNullable<Here['offer']>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      // The visit is opened only now, or carried on with if the phone has one here.
      const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
        method: 'POST',
        body: { code },
        quiet: true,
      });
      const kept = await callServer<Kept>(
        `/api/visits/${encodeURIComponent(visitId)}/docks/punch-card/cards`,
        { method: 'POST', body: { name: name.trim() }, quiet: true },
      );
      keepCard(here.restaurant, kept);
      leaveFor(kept);
    } catch (error) {
      setBusy(false);
      setProblem(
        (error instanceof ServerError && error.code !== undefined
          ? REASONS[error.code]
          : undefined) ?? 'Your card was not started. Check your internet, then try again.',
      );
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cx(STRIP, INK[offer.theme])}>
        <span className="min-w-0 grow">
          <span className="block text-title">Start your punch card</span>
          <span className="block break-words">
            {offer.stampsNeeded} stamps: {offer.reward}
          </span>
        </span>
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-full border-2 border-dashed border-current"
        >
          <Gift className="size-5" />
        </span>
      </button>
      {open && (
        <Sheet open onClose={() => setOpen(false)} title="Start your punch card">
          <form className="flex flex-col gap-4" onSubmit={(e) => void start(e)}>
            <Field
              label="Your first name"
              hint="So that staff know whose card it is."
              autoComplete="given-name"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              {...(problem === undefined ? {} : { error: problem })}
            />
            <Button type="submit" block busy={busy} disabled={name.trim() === ''}>
              Start my card
            </Button>
            <p className="text-on-surface-variant">
              Had a card here before? Ask at the counter, they can find it.
            </p>
          </form>
        </Sheet>
      )}
    </>
  );
}
