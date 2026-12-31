import { Button } from '@flicker/ui';
import { ConciergeBell } from 'lucide-react';
import type { OpenCall } from './use-calls';

export function CallButton({
  calls,
  busy = false,
  onClick,
}: {
  calls: readonly OpenCall[];
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      look="secondary"
      className="shrink-0"
      busy={busy}
      icon={<ConciergeBell aria-hidden className="size-5 shrink-0" />}
      onClick={onClick}
    >
      {calls.some((c) => c.taken)
        ? 'Waiter is coming'
        : calls.length > 0
          ? 'Waiter called'
          : 'Call waiter'}
    </Button>
  );
}
