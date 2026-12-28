import { CircleAlert } from 'lucide-react';
import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from './cx';

export type FieldProps = Omit<ComponentPropsWithRef<'input'>, 'prefix'> & {
  label: string;
  hint?: string;
  error?: string | undefined;
  /** Short text inside the box before the value, such as ₹ or +91. */
  prefix?: ReactNode;
};

export function Field(props: FieldProps) {
  const { label, hint, error, prefix, className, id, ...rest } = props;
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const described = cx(rest['aria-describedby'], hint && hintId, error && errorId);
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={inputId} className="text-label">
        {label}
      </label>
      <div
        className={cx(
          'flex min-h-touch items-center gap-2 rounded-md border bg-surface-bright px-3',
          'focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary',
          error ? 'border-error' : 'border-outline',
        )}
      >
        {prefix && <span className="text-body-lg text-on-surface-variant">{prefix}</span>}
        {/* 16px text stops iPhones zooming on focus. */}
        <input
          id={inputId}
          className="h-touch w-full min-w-0 bg-transparent text-body-lg outline-none"
          {...rest}
          aria-invalid={error ? true : rest['aria-invalid']}
          aria-describedby={described || undefined}
        />
      </div>
      {hint && (
        <p id={hintId} className="text-caption text-on-surface-variant">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="flex items-center gap-1 text-label text-on-surface">
          <CircleAlert aria-hidden className="size-4 shrink-0 text-error" />
          {error}
        </p>
      )}
    </div>
  );
}
