import { Component, useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { TableDrawing, type Picture } from './drawings';

const LINK = 'inline-flex min-h-touch items-center text-label-lg underline underline-offset-4';

/** In place of a whole page: what happened, and the one thing to do next. */
export function FullPage({
  picture,
  title,
  children,
  action,
  note,
}: {
  picture: Picture;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-start py-6 lg:py-16">
      <TableDrawing of={picture} className="mb-6 w-72" />
      <h2 className="text-headline">{title}</h2>
      <div className="mt-2 text-body-lg text-on-surface-variant">{children}</div>
      {action && <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">{action}</div>}
      {note && <div className="mt-6 text-on-surface-variant">{note}</div>}
    </div>
  );
}

/** Calls `check` again and again, at a time of its own on each device, and when the network is back. */
function useCheckAgain(check: () => void) {
  const now = useRef(check);
  useEffect(() => {
    now.current = check;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const later = () => {
      timer = setTimeout(
        () => {
          if (document.visibilityState === 'visible') now.current();
          later();
        },
        15_000 + Math.random() * 15_000,
      );
    };
    later();
    const online = () => now.current();
    window.addEventListener('online', online);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  }, []);
}

/** Our server does not answer. */
export function ServerDown({
  onCheck,
  title = 'Closed for a few minutes',
  children,
}: {
  onCheck: () => void;
  title?: string;
  /** What still works meanwhile. Only what is true in this app. */
  children?: ReactNode;
}) {
  useCheckAgain(onCheck);
  return (
    <div role="alert">
      <FullPage
        picture="closed"
        title={title}
        action={<Button onClick={onCheck}>Check now</Button>}
        note={children}
      >
        We are working on the server. This page opens by itself when we are back.
      </FullPage>
    </div>
  );
}

/** The device has no connection, and nothing saved to go on with. */
export function NoInternet({
  onRetry,
  title = 'No internet',
  children,
}: {
  onRetry: () => void;
  title?: string;
  children: ReactNode;
}) {
  useCheckAgain(onRetry);
  return (
    <div role="alert">
      <FullPage
        picture="offline"
        title={title}
        action={<Button onClick={onRetry}>Try again</Button>}
      >
        {children}
      </FullPage>
    </div>
  );
}

/** Four letters and digits, the same for the same fault. */
export function faultCode(error: unknown): string {
  let sum = 0x811c9dc5;
  for (const c of error instanceof Error ? `${error.name}: ${error.message}` : String(error)) {
    sum = Math.imul(sum ^ (c.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return ((sum ^ (sum >>> 16)) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

type BoundaryProps = {
  /** Where the link "Home" goes. Left out: there is no link. */
  home?: string;
  /** Said first, where it is true. */
  safe?: string;
  children: ReactNode;
};

/** A screen that breaks says so in its own place, and the rest of the app goes on. */
export class Boundary extends Component<BoundaryProps, { error?: unknown; failed: boolean }> {
  override state = { failed: false, error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }
  override render() {
    const { home, safe, children } = this.props;
    if (!this.state.failed) return children;
    return (
      <div role="alert">
        <FullPage
          picture="tilted"
          title="This screen did not open"
          action={
            <>
              <Button onClick={() => window.location.reload()}>Open again</Button>
              {home !== undefined && (
                <a href={home} className={LINK}>
                  Home
                </a>
              )}
            </>
          }
          note={`If it keeps happening, tell us this code: ${faultCode(this.state.error)}`}
        >
          {[safe, home === undefined ? 'Open it again.' : 'Open it again, or go back to Home.']
            .filter(Boolean)
            .join(' ')}
        </FullPage>
      </div>
    );
  }
}
