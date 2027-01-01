import { callServer, type AtPinProps } from '@flicker/dock-sdk/ui';
import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { needWords } from './model';
import { useRing } from './ring';

const LOOK_MS = 15_000;
const NONE = { orders: 0, calls: 0 };

/** On a screen that locked itself: tables still wait, so it says how many and goes on ringing. */
export default function AtPin({ onBoard }: AtPinProps) {
  // Cooks do not answer tables.
  return onBoard ? null : <Waiting />;
}

function Waiting() {
  const [{ orders, calls }, setWaiting] = useState(NONE);
  useEffect(() => {
    let gone = false;
    const look = () =>
      void callServer<typeof NONE>('/api/locked/device/qr/waiting', {
        background: true,
        quiet: true,
      }).then(
        (answer) => !gone && setWaiting(answer),
        // Switched off, or no internet. The names are what matters here.
        () => !gone && setWaiting(NONE),
      );
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);
  // Only numbers are known here, so each one more counts as new.
  useRing([...numbered('order', orders), ...numbered('call', calls)]);
  if (orders + calls === 0) return null;
  return (
    <p
      role="status"
      className="mx-auto mb-4 flex w-full max-w-sm items-center gap-3 rounded bg-secondary-container p-3 text-on-secondary-container"
    >
      <BellRing aria-hidden className="size-5 shrink-0" />
      <span>
        {[orders > 0 && needWords.orders(orders), calls > 0 && needWords.calls(calls)]
          .filter(Boolean)
          .join(', ')}
      </span>
    </p>
  );
}

const numbered = (kind: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${kind} ${i}`);
