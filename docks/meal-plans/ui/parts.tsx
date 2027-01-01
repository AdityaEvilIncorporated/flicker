import type { ReactNode } from 'react';

export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const LINE = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';

/** A name, a smaller line under it, and what stands at the end. */
export const Words = ({
  name,
  under,
  end,
}: {
  name: ReactNode;
  under?: ReactNode;
  end?: ReactNode;
}) => (
  <>
    <span className="min-w-0 grow">
      <span className="block text-label-lg break-words">{name}</span>
      {under !== undefined && (
        <span className="block text-caption text-on-surface-variant">{under}</span>
      )}
    </span>
    {end !== undefined && <span className="shrink-0 text-right">{end}</span>}
  </>
);

/** One of a few. The chosen one is black. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V | undefined;
  options: readonly { readonly value: V; readonly label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p aria-hidden className="text-label">
        {label}
      </p>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {options.map((one) => (
          <button
            key={one.value}
            type="button"
            aria-pressed={one.value === value}
            onClick={() => onChange(one.value)}
            className="pick"
          >
            {one.label}
          </button>
        ))}
      </div>
    </div>
  );
}
