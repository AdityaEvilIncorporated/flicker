import { Toggle } from '@flicker/ui';
import type { ReactNode } from 'react';

/** A switch, and right under it what it needs while it is on. */
export function Limit({
  label,
  hint,
  on,
  disabled,
  onChange,
  children,
}: {
  label: string;
  hint?: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="px-4">
      <Toggle label={label} hint={hint} checked={on} disabled={disabled} onChange={onChange} />
      {on && children && <div className="flex flex-col gap-3 pt-1 pb-3">{children}</div>}
    </div>
  );
}
