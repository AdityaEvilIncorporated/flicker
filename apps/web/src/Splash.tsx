import { Store } from 'lucide-react';

// The name people see, put in when the app is built.
declare const SITE_NAME: string;

/** Shown while the app finds out who is here. */
export function Splash() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-primary text-on-primary">
      <span
        aria-hidden
        className="grid size-20 place-items-center rounded-2xl bg-on-primary text-primary"
      >
        <Store className="size-10" />
      </span>
      <h1 className="text-headline">{SITE_NAME}</h1>
      <p role="status" className="sr-only">
        Loading
      </p>
    </main>
  );
}
