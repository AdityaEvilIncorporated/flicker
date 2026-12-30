import { CircleAlert } from 'lucide-react';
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

/** The PIN is shown only as dots. The last digit hands it over and clears it. */
export function PinPad({ onSubmit, error, disabled = false }: PinPadProps) {
  const [pin, setPin] = useState('');
  const box = useRef<HTMLDivElement>(null);

  // A new message box for each try, so the same error is read out again.
  const [tries, setTries] = useState(0);
  // Ready for a keyboard, without moving the page. Again after the keys were switched off.
  useEffect(() => {
    if (!disabled) box.current?.focus({ preventScroll: true });
  }, [disabled]);

  // Two keys can come before the screen is drawn again, so the digits are counted here.
  const typed = useRef('');
  const press = (key: string) => {
    if (disabled) return;
    const next = pinKey(typed.current, key);
    const full = next.length === PIN_LENGTH;
    typed.current = full ? '' : next;
    setPin(typed.current);
    if (!full) return;
    setTries((n) => n + 1);
    // The keys may switch off now, which would drop the keyboard's place.
    box.current?.focus({ preventScroll: true });
    onSubmit(next);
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
        press(e.key);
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
      </div>
    </div>
  );
}
