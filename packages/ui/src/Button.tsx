import { LoaderCircle } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from './cx';

const LOOKS = {
  primary: 'bg-primary text-on-primary border-primary',
  secondary: 'bg-surface-bright text-on-surface border-outline',
  urgent: 'bg-secondary text-on-secondary border-secondary',
  danger: 'bg-error text-on-error border-error',
  quiet: 'bg-transparent text-primary border-transparent',
};

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  look?: keyof typeof LOOKS;
  icon?: ReactNode;
  /** Shows a spinner and ignores taps, so one action is not sent twice. */
  busy?: boolean;
  block?: boolean;
};

/** Labels are a verb and an object: "Send to kitchen", never "OK". */
export function Button({
  look = 'primary',
  icon,
  busy = false,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex min-h-touch min-w-touch items-center justify-center gap-2 rounded border px-4 py-2 text-label-lg',
        'transition-transform duration-150 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100',
        LOOKS[look],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      {busy ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : icon}
      {children}
    </button>
  );
}
