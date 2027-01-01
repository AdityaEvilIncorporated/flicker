import { LoaderCircle } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from './cx';
import { KeyCap } from './KeyCap';

const LOOKS = {
  primary: 'bg-primary text-on-primary',
  secondary: 'bg-surface-high text-on-surface',
  urgent: 'bg-new-order text-on-new-order',
  danger: 'bg-error text-on-error',
  quiet: 'bg-transparent text-primary',
};

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  look?: keyof typeof LOOKS;
  icon?: ReactNode;
  /** Shows a spinner and ignores taps, so one action is not sent twice. */
  busy?: boolean;
  block?: boolean;
  /** The key that presses it, as in `aria-keyshortcuts`: "b", "Control+Enter". See the README. */
  shortcut?: string | undefined;
};

/** Labels are a verb and an object: "Send to kitchen", never "OK". */
export function Button({
  look = 'primary',
  icon,
  busy = false,
  block = false,
  shortcut,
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
      aria-keyshortcuts={shortcut}
      className={cx(
        'inline-flex min-h-touch min-w-touch items-center justify-center gap-2 rounded px-5 py-2 text-label-lg',
        'active:brightness-90 disabled:opacity-50 disabled:active:brightness-100',
        LOOKS[look],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      {busy ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : icon}
      {children}
      {shortcut && <KeyCap keys={shortcut} />}
    </button>
  );
}
