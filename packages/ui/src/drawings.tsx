import { cx } from './cx';

/** The mark: a cafe table seen from the side. `text-primary` or another text colour sets it. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cx('shrink-0', className)}>
      <rect x="2" y="7" width="28" height="5" rx="1.5" fill="currentColor" />
      <path
        d="M16 12V24M8 27.5C12 26.5 14.5 25.5 16 23C17.5 25.5 20 26.5 24 27.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The cafe table: laid, or with its chairs put up because nothing is open yet. */
export function TableDrawing({
  closed = false,
  className,
}: {
  closed?: boolean;
  className?: string;
}) {
  const chair = (transform: string) => (
    <g transform={transform}>
      <path d="M2 -44C-2 -26 3 -12 6 0H36M8 0L3 38M34 0L39 38M6 18H37" />
      <path d="M4 -34C8 -30 8 -18 6 -8" strokeWidth="2" />
    </g>
  );
  return (
    <svg
      viewBox="0 0 300 160"
      aria-hidden
      className={cx('max-w-full', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 152H286" className="text-outline-variant" strokeWidth="2" />
      <rect x="98" y="85" width="104" height="9" rx="2" className="fill-primary" stroke="none" />
      <path d="M150 94V146M126 150C136 146 144 146 150 142C156 146 164 146 174 150" />
      {closed ? (
        <>
          {chair('translate(92 84) scale(1 -1)')}
          {chair('translate(208 84) scale(-1 -1)')}
        </>
      ) : (
        <>
          <path d="M120 83H150M124 81V75H146V81M164 83V69H180V83M180 72C188 72 188 80 180 80" />
          {chair('translate(66 112)')}
          {chair('translate(234 112) scale(-1 1)')}
        </>
      )}
    </svg>
  );
}
