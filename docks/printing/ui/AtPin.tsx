import { callServer } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';
import { useLinks } from './links';
import { slipCount } from './model';

const LOOK_MS = 60_000;

/** On the locked screen of a device that prints. It asks for a number only: nobody is signed in. */
export default function AtPin() {
  const prints = Object.keys(useLinks()).length > 0;
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (!prints) return undefined;
    let gone = false;
    const look = () => {
      if (document.visibilityState !== 'visible') return;
      callServer<{ waiting: number }>('/api/locked/device/printing/waiting', {
        background: true,
        quiet: true,
      }).then(
        (answer) => !gone && setWaiting(answer.waiting),
        // Switched off, or no internet. The names are what matters here.
        () => !gone && setWaiting(0),
      );
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [prints]);
  if (!prints || waiting === 0) return null;
  return (
    <p
      role="status"
      className="mx-auto mb-4 w-full max-w-sm rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      {slipCount(waiting)} {waiting === 1 ? 'waits' : 'wait'} to be printed. Unlock this screen to
      print.
    </p>
  );
}
