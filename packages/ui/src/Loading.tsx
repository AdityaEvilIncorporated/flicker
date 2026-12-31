import { createContext, useContext, useEffect, useState } from 'react';
import { cx } from './cx';

/** What is coming: a list, the tables of a floor, a menu, or the kitchen's tickets. */
export type LoadingShape = 'rows' | 'tables' | 'menu' | 'tickets';

const ShapeContext = createContext<LoadingShape>('rows');
/** Around a screen: everything in it that loads keeps this shape. */
export const LoadingShapeProvider = ShapeContext.Provider;

/** A page that opens faster than this shows no loading at all. */
const SHOW_MS = 300;
const SLOW_MS = 8_000;

// One wait often has two parts, the screen and then its data. They count as one.
let last = { since: 0, ended: 0 };

type Wait = 'short' | 'shown' | 'slow';
/** Whether to show that it is loading yet, and whether that takes long. */
export function useWait(): Wait {
  const [since] = useState(() => {
    const now = performance.now();
    return last.ended > 0 && now - last.ended < 100 ? last.since : now;
  });
  const stage = (waited: number): Wait =>
    waited >= SLOW_MS ? 'slow' : waited >= SHOW_MS ? 'shown' : 'short';
  const [at, setAt] = useState(() => stage(performance.now() - since));
  useEffect(() => {
    const timers = [SHOW_MS, SLOW_MS].map((ms) =>
      setTimeout(() => setAt(stage(ms)), Math.max(0, since + ms - performance.now())),
    );
    return () => {
      timers.forEach(clearTimeout);
      last = { since, ended: performance.now() };
    };
  }, [since]);
  return at;
}

export function StillLoading({ onRetry }: { onRetry?: (() => void) | undefined }) {
  return (
    <p>
      <span className="text-label-lg">Still loading.</span> The connection is slow.{' '}
      <button
        type="button"
        className="min-h-touch text-label-lg underline underline-offset-4"
        onClick={onRetry ?? (() => window.location.reload())}
      >
        Try again
      </button>
    </p>
  );
}

const Grey = ({ className }: { className: string }) => (
  <div className={cx('rounded bg-surface-high', className)} />
);
const CARD = 'rounded-md border border-outline-variant p-4';
const LINES = 'divide-y divide-outline-variant';

const SHAPES: Record<LoadingShape, (rows: number) => React.ReactNode> = {
  rows: (rows) => (
    <div className={cx(LINES, 'rounded-md border border-outline-variant')}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-16 flex-col justify-center gap-2 px-4 py-3">
          <Grey className={cx('h-4', i % 2 ? 'w-1/3' : 'w-2/5')} />
          <Grey className="h-3 w-1/5" />
        </div>
      ))}
    </div>
  ),
  tables: () => (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className={cx(CARD, 'min-h-24')}>
          <Grey className="h-5 w-10" />
          <Grey className="mt-3 h-3 w-16" />
        </div>
      ))}
    </div>
  ),
  menu: () => (
    <div className="flex flex-col gap-6">
      {[3, 2].map((rows) => (
        <div key={rows}>
          <Grey className="h-5 w-24" />
          <div className={LINES}>
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex items-center gap-3 py-4">
                <Grey className="size-4" />
                <div className="grow">
                  <Grey className={cx('h-4', i % 2 ? 'w-2/5' : 'w-1/2')} />
                  <Grey className="mt-2 h-3 w-12" />
                </div>
                <Grey className="h-11 w-16" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  ),
  tickets: () => (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {[2, 1, 2].map((rows, i) => (
        <div key={i} className={cx(CARD, 'self-start')}>
          <Grey className="h-6 w-14" />
          <div className={cx(LINES, 'mt-2')}>
            {Array.from({ length: rows }, (_, k) => (
              <div key={k} className="py-3">
                <Grey className={cx('h-4', k % 2 ? 'w-1/2' : 'w-2/3')} />
              </div>
            ))}
          </div>
          <Grey className="mt-1 h-12 w-full" />
        </div>
      ))}
    </div>
  ),
};

/** Grey shapes in the place of what is coming, so nothing jumps when it arrives. */
export function Loading({
  rows = 3,
  shape,
  label = 'Loading',
  onRetry,
}: {
  rows?: number;
  /** Left out: the one of the screen it is on. */
  shape?: LoadingShape;
  label?: string;
  /** Asks again. Left out: the page is opened again. */
  onRetry?: () => void;
}) {
  const around = useContext(ShapeContext);
  const wait = useWait();
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="sr-only">
        {label}
      </p>
      {wait === 'slow' && <StillLoading onRetry={onRetry} />}
      {/* The room is kept from the start. */}
      <div aria-hidden className={cx(wait === 'short' && 'invisible')}>
        {SHAPES[shape ?? around](rows)}
      </div>
    </div>
  );
}
