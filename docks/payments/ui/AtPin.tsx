import { callServer, useRing, type AtPinProps } from '@flicker/dock-sdk/ui';
import { IndianRupee } from 'lucide-react';
import { useEffect, useState } from 'react';

const LOOK_MS = 15_000;

/** On a screen that locked itself: guests who paid by UPI still wait for somebody to look. */
export default function AtPin({ onBoard }: AtPinProps) {
  // Cooks do not take money.
  return onBoard ? null : <Waiting />;
}

function Waiting() {
  const [said, setSaid] = useState(0);
  useEffect(() => {
    let gone = false;
    const look = () =>
      void callServer<{ said: number }>('/api/locked/device/payments/waiting', {
        ...{ background: true, quiet: true },
      }).then(
        (answer) => !gone && setSaid(answer.said),
        // Switched off, or no internet. The names are what matters here.
        () => !gone && setSaid(0),
      );
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);
  // Only the number is known here, so each one more counts as new.
  useRing(Array.from({ length: said }, (_, i) => `claim ${i}`));
  if (said === 0) return null;
  return (
    <p
      role="status"
      className="mx-auto mb-4 flex w-full max-w-sm items-center gap-3 rounded bg-secondary-container p-3 text-on-secondary-container"
    >
      <IndianRupee aria-hidden className="size-5 shrink-0" />
      <span>{said === 1 ? '1 guest says they' : `${said} guests say they`} paid by UPI</span>
    </p>
  );
}
