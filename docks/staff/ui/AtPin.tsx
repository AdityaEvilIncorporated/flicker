import { callServer } from '@flicker/dock-sdk/ui';
import { Button, QrDisplay } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { codeLink, readWish, setWish, useWish } from './scanned';

/** How often a device that shows no code asks whether it should. */
const LOOK_MS = 5 * 60_000;
const SOON_MS = 5_000;

interface Shown {
  readonly code: string;
  readonly until: number;
}

/** Above the names on a device in the restaurant: the code that staff scan, new every half minute. */
export default function AtPin() {
  const shown = useCode();
  const left = useSecondsTo(shown?.until);
  useWish();
  if (shown === undefined) return null;
  return (
    <section
      aria-label="Check in"
      className="panel mx-auto mb-4 flex w-full max-w-lg items-center gap-4 p-4"
    >
      <div className="w-36 shrink-0 sm:w-48 [&_figure]:border-0 [&_figure]:p-0">
        <QrDisplay value={codeLink(shown.code)} label="Code to check in or out" />
      </div>
      <div className="flex min-w-0 flex-col items-start gap-2">
        <h2 className="text-title">Scan to check in or out</h2>
        <p className="text-on-surface-variant" aria-hidden>
          New code in {left} s
        </p>
        {readWish()?.code === null ? (
          <p role="status">Now tap your name and enter your PIN.</p>
        ) : (
          <Button look="secondary" onClick={() => setWish({ code: null, at: Date.now() })}>
            Use my PIN
          </Button>
        )}
      </div>
    </section>
  );
}

function useCode(): Shown | undefined {
  const [shown, setShown] = useState<Shown>();
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(timer);
      // Asked again as soon as somebody looks.
      if (document.visibilityState !== 'visible') return;
      callServer<{ code: string | null; changesInMs: number }>('/api/locked/device/staff/code', {
        background: true,
        quiet: true,
        timeoutMs: 8_000,
      }).then(
        ({ code, changesInMs }) => {
          if (gone) return;
          setShown(code === null ? undefined : { code, until: Date.now() + changesInMs });
          timer = setTimeout(ask, code === null ? LOOK_MS : changesInMs + 200);
        },
        () => {
          if (gone) return;
          // An old code would only be refused. Their PIN works without internet too.
          setShown((now) => (now && now.until > Date.now() - 30_000 ? now : undefined));
          timer = setTimeout(ask, SOON_MS * 3);
        },
      );
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, []);
  return shown;
}

function useSecondsTo(until: number | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (until === undefined) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [until]);
  return until === undefined ? 0 : Math.min(30, Math.max(0, Math.ceil((until - now) / 1_000)));
}
