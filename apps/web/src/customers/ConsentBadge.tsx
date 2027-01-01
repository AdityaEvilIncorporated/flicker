import { cx } from '@flicker/ui';
import { Bell, BellOff } from 'lucide-react';

/** Always pairs an icon with words so consent status never relies on colour alone. */
export function ConsentBadge({ agreed }: { readonly agreed: boolean }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-label whitespace-nowrap',
        agreed
          ? 'bg-primary-container text-on-primary-container'
          : 'bg-surface-mid text-on-surface-variant',
      )}
    >
      {agreed ? (
        <Bell aria-hidden className="size-4 shrink-0" />
      ) : (
        <BellOff aria-hidden className="size-4 shrink-0" />
      )}
      {agreed ? 'Messages on' : 'Messages off'}
    </span>
  );
}
