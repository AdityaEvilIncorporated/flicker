import { useMemo } from 'react';
import { cx } from './cx';
import { qrPath } from './qr';

export type QrDisplayProps = {
  value: string;
  /** Says what the code is, for screen readers. */
  label: string;
  /** For data split over several codes, such as 2 of 4. */
  part?: { at: number; of: number };
};

/** Always black on white, in dark mode too, because scanners expect that. */
export function QrDisplay({ value, label, part }: QrDisplayProps) {
  const { size, path } = useMemo(() => qrPath(value), [value]);
  return (
    <figure className="mx-auto flex w-full max-w-72 flex-col gap-2 rounded-md border border-outline-variant bg-white p-3 text-black">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
        className="w-full"
      >
        <path d={path} fill="currentColor" />
      </svg>
      {part && (
        <figcaption className="flex flex-col gap-1 text-center text-label">
          <span aria-hidden className="flex gap-1">
            {Array.from({ length: part.of }, (_, i) => (
              <span
                key={i}
                className={cx('h-1.5 grow rounded-full', i < part.at ? 'bg-black' : 'bg-black/15')}
              />
            ))}
          </span>
          Code {part.at} of {part.of}
        </figcaption>
      )}
    </figure>
  );
}
