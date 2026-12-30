import { CircleAlert, CirclePause, CloudOff, Inbox, LockKeyhole, RefreshCw } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { cx } from './cx';
import { useToastLayer } from './Toast';

/** Grey shapes in the place of the content, so nothing jumps when it arrives. */
export function Loading({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className="animate-pulse rounded-md border border-outline-variant p-4"
        >
          <div className="h-4 w-2/5 rounded-full bg-surface-high" />
          <div className="mt-3 h-3 w-3/5 rounded-full bg-surface-high" />
        </div>
      ))}
    </div>
  );
}

type StateProps = {
  /** What happened. */
  title: string;
  children?: ReactNode;
  /** The one thing to do next. */
  action?: ReactNode;
};

function State({
  title,
  children,
  action,
  icon,
  className,
}: StateProps & { icon: ReactNode; className: string }) {
  return (
    <div
      className={cx(
        'mx-auto flex w-full max-w-sm flex-col items-center gap-2 rounded-md border p-6 text-center',
        className,
      )}
    >
      {icon}
      <h2 className="text-heading">{title}</h2>
      {children && <p className="text-body">{children}</p>}
      {action && <div className="mt-2 flex w-full flex-col gap-2">{action}</div>}
    </div>
  );
}

const BADGE = 'grid size-14 place-items-center rounded-full';

export function Empty(props: StateProps) {
  return (
    <State
      {...props}
      className="border-outline-variant bg-surface-bright"
      icon={
        <span aria-hidden className={cx(BADGE, 'bg-primary-container text-on-primary-container')}>
          <Inbox className="size-7" />
        </span>
      }
    />
  );
}

export function ErrorState(props: StateProps) {
  return (
    <div role="alert">
      <State
        {...props}
        className="border-error bg-error-container text-on-error-container"
        icon={
          <span aria-hidden className={cx(BADGE, 'bg-error text-on-error')}>
            <CircleAlert className="size-7" />
          </span>
        }
      />
    </div>
  );
}

/** Work goes on without internet, so this is a banner above it, not a wall in front of it. */
export function OfflineBanner({ queued = 0, onRetry }: { queued?: number; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-md border border-secondary bg-secondary-container p-4 text-on-secondary-container"
    >
      <div className="flex gap-2">
        <CloudOff aria-hidden className="size-5 shrink-0" />
        <div>
          <p className="text-title">{queued ? `Offline, ${queued} waiting to send` : 'Offline'}</p>
          <p>Keep working. What is saved on this device sends when the internet is back.</p>
        </div>
      </div>
      {onRetry && (
        <Button
          look="urgent"
          block
          icon={<RefreshCw aria-hidden className="size-5" />}
          onClick={onRetry}
        >
          Retry sync
        </Button>
      )}
    </div>
  );
}

/** On staff screens, while our team has turned off ordering from diners' phones. */
export function OrderingOff({ listed = false }: { listed?: boolean }) {
  return (
    <div
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CirclePause aria-hidden className="mt-0.5 size-5 shrink-0" />
      <div>
        <p className="text-title">Diners cannot order in the app</p>
        <p>
          Our support team has turned it off.{' '}
          {listed
            ? 'Accept and finish the orders below as usual.'
            : 'Accept and finish orders already sent as usual.'}{' '}
          Waiter calls, the menu and WhatsApp still work.
        </p>
      </div>
    </div>
  );
}

/** Above anything done only to try things out. Says what does not happen. */
export function PracticeNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-outline p-3">
      <strong className="text-label-lg">Practice.</strong> {children}
    </p>
  );
}

/** Fill the screen with this and remove what was behind it, so nothing can be read while locked. */
export function Locked({ title = 'Screen locked', children, action }: Partial<StateProps>) {
  const { hide } = useToastLayer();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => hide(), [hide]);
  // Moves screen readers and keyboards to the lock screen.
  useEffect(() => heading.current?.focus(), []);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-surface p-6 text-center">
      <span aria-hidden className={cx(BADGE, 'bg-primary-container text-on-primary-container')}>
        <LockKeyhole className="size-7" />
      </span>
      <h1 ref={heading} tabIndex={-1} className="text-headline outline-none">
        {title}
      </h1>
      {children && <p className="max-w-sm text-on-surface-variant">{children}</p>}
      {action && <div className="mt-3 flex w-full max-w-xs flex-col gap-2">{action}</div>}
    </main>
  );
}
