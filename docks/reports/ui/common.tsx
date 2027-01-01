import { isNoAnswer, useServer, type Loaded, type ServerError } from '@flicker/dock-sdk/ui';
import { Button, cx, ErrorState, Loading } from '@flicker/ui';
import type { ReactNode } from 'react';
import type { Missing } from '../figures';
import { exact, plural, whenText, type Bar } from './model';

export const LINK = 'text-primary underline underline-offset-4';

export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="max-w-prose text-on-surface-variant">{children}</p>
);

export function Part({
  title,
  children,
  hint,
  bare = false,
}: {
  title: string;
  children: ReactNode;
  hint?: string | undefined;
  /** What is in it brings its own sheet, as a table does. */
  bare?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={cx('flex break-inside-avoid flex-col gap-2', !bare && 'panel p-4 print:p-0')}
    >
      <h2 className="text-title">{title}</h2>
      {hint !== undefined && <Hint>{hint}</Hint>}
      {children}
    </section>
  );
}

/** A name and an amount, as in an account book. */
export const Line = ({
  name,
  children,
  isSum = false,
}: {
  name: ReactNode;
  children: ReactNode;
  /** Under a rule: what the lines above come to. */
  isSum?: boolean;
}) => (
  <div
    className={`flex min-h-8 items-baseline justify-between gap-4 py-1 print:min-h-0 ${
      isSum ? 'border-t border-on-surface text-label-lg' : ''
    }`}
  >
    <dt className="min-w-0 break-words">{name}</dt>
    <dd className="shrink-0 tabular-nums">{children}</dd>
  </div>
);
export const Money = ({
  name,
  paise,
  isSum = false,
}: {
  name: ReactNode;
  paise: number;
  isSum?: boolean;
}) => (
  <Line name={name} isSum={isSum}>
    {exact(paise)}
  </Line>
);

/** Lengths to compare at a glance, with the figure beside each. */
export function Bars({
  label,
  bars,
  show,
}: {
  label: string;
  bars: readonly Bar[];
  show: (value: number) => string;
}) {
  const top = Math.max(1, ...bars.map((b) => b.value));
  return (
    <ul
      aria-label={label}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5"
    >
      {bars.map(({ key, label: name, value }) => (
        <li key={key} className="contents">
          <span className="whitespace-nowrap text-on-surface-variant">{name}</span>
          <span
            aria-hidden
            className="h-3 rounded-r-sm bg-on-surface [print-color-adjust:exact]"
            style={{ width: `${(Math.max(0, value) / top) * 100}%` }}
          />
          <span className="text-right tabular-nums">{show(value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Says why there may be more than these figures show. On paper too. */
export function NotComplete({ missing: { devices, held } }: { missing: Missing }) {
  if (devices.length === 0 && held === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-1 rounded bg-secondary-container p-3 text-on-secondary-container"
    >
      <p className="text-label-lg">These figures may not be complete</p>
      {devices.map(({ name, lastSeenAt }) => (
        <p key={`${name} ${lastSeenAt}`}>
          {name} was last heard from on {whenText(lastSeenAt)}. Open it with internet, so that it
          sends what it has.
        </p>
      ))}
      {held > 0 && (
        <p>
          {plural(held, 'record', 'records')} made without internet {held === 1 ? 'waits' : 'wait'}{' '}
          for a manager.{' '}
          <a href="#/records/review" className="underline underline-offset-4 print:hidden">
            Look at {held === 1 ? 'it' : 'them'}
          </a>
        </p>
      )}
    </div>
  );
}

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={reload} />;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load this'}
      action={<Button onClick={reload}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Reports need the internet. Check it, then try again.' : error.message}
    </ErrorState>
  );
}

/** One page of a report, as it was when it was asked for. */
export function Report<T extends { missing: Missing }>({
  path,
  children,
  onLoaded,
}: {
  path: string;
  children: (data: T) => ReactNode;
  onLoaded: (report: Pick<Loaded<T>, 'loadedAt' | 'reload' | 'error'>) => ReactNode;
}) {
  const { data, error, loadedAt, reload } = useServer<T>(path);
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  return (
    <div className="flex flex-col gap-6">
      <NotComplete missing={data.missing} />
      {children(data)}
      {onLoaded({ loadedAt, reload, error })}
    </div>
  );
}
