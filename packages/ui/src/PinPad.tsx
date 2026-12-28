import { ArrowRight, CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cx } from './cx';
import { PIN_LENGTH, pinKey } from './pin';

export type PinPadProps = {
  onSubmit: (pin: string) => void;
  error?: string | undefined;
  /** For example while the PIN is being checked, or after too many tries. */
  disabled?: boolean;
};

const KEY =
  'h-14 rounded-md border border-outline-variant bg-surface-bright text-heading disabled:opacity-50';

/** The PIN is shown only as dots, and is cleared as soon as it is handed over. */
export function PinPad({ onSubmit, error, disabled = false }: PinPadProps) {
  const [pin, setPin] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const full = pin.length === PIN_LENGTH;

  // A new message box for each try, so the same error is read out again.
  const [tries, setTries] = useState(0);
  // Ready for a keyboard, without moving the page. Again after the keys were switched off.
  useEffect(() => {
    if (!disabled) box.current?.focus({ preventScroll: true });
  }, [disabled]);

  const press = (key: string) => setPin((now) => pinKey(now, key));
  const submit = () => {
    if (!full || disabled) return;
    setPin('');
    setTries((n) => n + 1);
    // The Unlock key switches off now, which would drop the keyboard's place.
    box.current?.focus({ preventScroll: true });
    onSubmit(pin);
  };

  return (
    <div
      ref={box}
      tabIndex={-1}
      data-autofocus
      role="group"
      aria-label="PIN pad"
      className="mx-auto flex w-full max-w-72 flex-col items-center gap-4 outline-none"
      onKeyDown={(e) => {
        // Browser shortcuts such as Ctrl+1 are not PIN digits.
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        // Enter on a focused key presses that key, not submit.
        if (e.key === 'Enter' && e.target === e.currentTarget) submit();
        else if (!disabled) press(e.key);
      }}
    >
      <p aria-live="polite" className="sr-only">
        {pin.length} of {PIN_LENGTH} digits entered
      </p>
      <div aria-hidden className="flex gap-3">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            className={cx(
              'size-3.5 rounded-full border-2',
              i < pin.length ? 'border-primary bg-primary' : 'border-outline',
            )}
          />
        ))}
      </div>
      {error && (
        <p key={tries} role="alert" className="flex items-center gap-1 text-label-lg">
          <CircleAlert aria-hidden className="size-4 shrink-0 text-error" />
          {error}
        </p>
      )}
      <div className="grid w-full grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button
            key={digit}
            type="button"
            className={KEY}
            disabled={disabled}
            onClick={() => press(digit)}
          >
            {digit}
          </button>
        ))}
        <button
          type="button"
          className={cx(KEY, 'text-label-lg')}
          disabled={disabled}
          onClick={() => press('Delete')}
        >
          Clear
        </button>
        <button type="button" className={KEY} disabled={disabled} onClick={() => press('0')}>
          0
        </button>
        <button
          type="button"
          aria-label="Unlock"
          className="grid h-14 place-items-center rounded-md bg-primary text-on-primary disabled:opacity-50"
          disabled={disabled || !full}
          onClick={submit}
        >
          <ArrowRight aria-hidden className="size-6" />
        </button>
      </div>
    </div>
  );
}
