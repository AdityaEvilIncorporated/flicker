import { Check, ChevronDown } from 'lucide-react';
import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from './cx';

type ChoiceProps = {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
};

const ROW = 'flex min-h-touch items-center gap-3 py-1';

/** A square tick box, for choosing any number of things that are saved together. */
export function Checkbox({ label, hint, checked, onChange, disabled, className }: ChoiceProps) {
  const id = useId();
  return (
    <label className={cx(ROW, disabled ? 'opacity-60' : 'cursor-pointer', className)}>
      <span className="relative grid size-6 shrink-0 place-items-center">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          aria-labelledby={`${id}-label`}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="peer size-6 cursor-[inherit] appearance-none rounded-sm border-2 border-outline bg-surface-bright checked:border-primary checked:bg-primary"
        />
        <Check
          aria-hidden
          className="pointer-events-none absolute size-5 text-on-primary opacity-0 peer-checked:opacity-100"
        />
      </span>
      <Words id={id} label={label} hint={hint} />
    </label>
  );
}

/** On or off. The label stands on the left and the switch on the right. */
export function Toggle({ label, hint, checked, onChange, disabled, className }: ChoiceProps) {
  const id = useId();
  return (
    <label
      className={cx(ROW, 'justify-between', disabled ? 'opacity-60' : 'cursor-pointer', className)}
    >
      <Words id={id} label={label} hint={hint} />
      <span className="relative h-7 w-12 shrink-0">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          aria-labelledby={`${id}-label`}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="peer h-7 w-12 cursor-[inherit] appearance-none rounded-full border-2 border-outline bg-surface-high checked:border-primary checked:bg-primary"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute top-1.5 left-1.5 size-4 rounded-full bg-outline transition-transform peer-checked:translate-x-5 peer-checked:bg-on-primary"
        />
      </span>
    </label>
  );
}

function Words({ id, label, hint }: { id: string; label: ReactNode; hint: ReactNode }) {
  return (
    <span className="min-w-0">
      <span id={`${id}-label`} className="block text-label-lg">
        {label}
      </span>
      {hint && (
        <span id={`${id}-hint`} className="block text-caption text-on-surface-variant">
          {hint}
        </span>
      )}
    </span>
  );
}

const BOX =
  'w-full rounded-md border border-outline bg-surface-bright px-3 text-body-lg text-on-surface';

export type SelectProps<T extends string> = {
  label: string;
  /** Read out but not shown, for a row that already says what it is about. */
  hideLabel?: boolean;
  value: T;
  options: readonly { readonly value: T; readonly label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
};

/** One of a few fixed choices. */
export function Select<T extends string>(props: SelectProps<T>) {
  const { label, hideLabel, value, options, onChange, disabled, className } = props;
  const id = useId();
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-label'}>
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => {
            const chosen = options.find((o) => o.value === e.target.value);
            if (chosen) onChange(chosen.value);
          }}
          className={cx(BOX, 'h-touch appearance-none pr-9 disabled:opacity-60')}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-3 size-5 -translate-y-1/2 text-on-surface-variant"
        />
      </div>
    </div>
  );
}

export type TextAreaProps = ComponentPropsWithRef<'textarea'> & { label: string; hint?: string };

export function TextArea({ label, hint, className, ...rest }: TextAreaProps) {
  const id = useId();
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-label">
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        className={cx(BOX, 'py-2')}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...rest}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-caption text-on-surface-variant">
          {hint}
        </p>
      )}
    </div>
  );
}
