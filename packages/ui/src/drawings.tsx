import type { ReactNode } from 'react';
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

const Chair = ({ at }: { at: string }) => (
  <g transform={at}>
    <path d="M2 -44C-2 -26 3 -12 6 0H36M8 0L3 38M34 0L39 38M6 18H37" />
    <path d="M4 -34C8 -30 8 -18 6 -8" strokeWidth="2" />
  </g>
);
/** What stands on it is drawn with 0, 0 as the middle of its top. */
const Table = ({ x = 150, children }: { x?: number; children?: ReactNode }) => (
  <g transform={`translate(${x} 90)`}>
    <rect x="-52" y="-5" width="104" height="9" rx="2" className="fill-primary" stroke="none" />
    <path d="M0 4V56M-24 60C-14 56 -6 56 0 52C6 56 14 56 24 60" />
    {children}
  </g>
);
const SEATS = (
  <>
    <Chair at="translate(66 112)" />
    <Chair at="translate(234 112) scale(-1 1)" />
  </>
);

const PICTURES = {
  laid: (
    <>
      <Table>
        <path d="M-30 -7H0M-26 -9V-15H-4V-9M14 -7V-21H30V-7ZM30 -18C38 -18 38 -10 30 -10" />
      </Table>
      {SEATS}
    </>
  ),
  /** A stand with a code to scan. */
  scan: (
    <>
      <Table>
        <path d="M-15 -7L-11 -40H15L19 -7Z" />
        <path
          d="M-6 -34h7v7h-7zM5 -34h7v7h-7zM-7 -23h7v7h-7zM5 -23h3v3h-3zM10 -19h3v3h-3z"
          fill="currentColor"
          stroke="none"
        />
      </Table>
      {SEATS}
    </>
  ),
  /** The chairs put up, because nothing is open. */
  closed: (
    <>
      <Table />
      <Chair at="translate(92 84) scale(1 -1)" />
      <Chair at="translate(208 84) scale(-1 -1)" />
    </>
  ),
  /** Two chairs, and no table between them. */
  missing: (
    <>
      <path
        d="M98 86H202M150 92V140M126 150C136 146 144 146 150 142C156 146 164 146 174 150"
        className="text-outline"
        strokeWidth="2"
        strokeDasharray="3 6"
      />
      <Chair at="translate(48 112)" />
      <Chair at="translate(252 112) scale(-1 1)" />
    </>
  ),
  /** A lamp whose plug is on the floor. */
  offline: (
    <>
      <Table x={120}>
        <path d="M-14 -7H10M-2 -7V-30M-20 -30H16L8 -56H-12Z" />
        <path d="M10 -7C40 -8 58 -14 62 10C66 40 60 58 92 58" strokeWidth="2" />
      </Table>
      <path d="M212 142h12v12h-12z" className="fill-secondary text-secondary" />
      <path d="M224 145h7M224 151h7M260 108v6M268 108v6" />
      <rect x="252" y="96" width="24" height="30" rx="4" />
    </>
  ),
  /** The table tips over, and the cup slides. */
  tilted: (
    <>
      <g transform="rotate(-9 124 150)">
        <Table>
          <path d="M-34 -8V-24H-16V-8ZM-16 -20C-7 -20 -7 -11 -16 -11" />
        </Table>
      </g>
      <path
        d="M172 150L186 142L198 146L186 152Z"
        className="fill-secondary-container text-secondary"
        strokeWidth="2"
      />
      <Chair at="translate(36 112)" />
    </>
  ),
};
export type Picture = keyof typeof PICTURES;

/** One cafe table and its chairs, in every state a page can be in. */
export function TableDrawing({
  of = 'laid',
  className,
}: {
  of?: Picture;
  className?: string | undefined;
}) {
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
      {PICTURES[of]}
    </svg>
  );
}
