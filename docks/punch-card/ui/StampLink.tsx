import { useSignedIn, type PartProps } from '@flicker/dock-sdk/ui';
import { Stamp } from 'lucide-react';
import { CARDS } from './model';

/** On a bill, or on an order while there are no bills: one tap to the guest's card. */
export default function StampLink({ context, canChange }: PartProps) {
  const { isOn } = useSignedIn();
  const { billId, orderId, stage } = context;
  if (stage === 'cancelled') return null;
  if (!canChange || (billId === undefined && (orderId === undefined || isOn('billing')))) {
    return null;
  }
  const what = billId === undefined ? `order/${orderId}` : `bill/${billId}`;
  return (
    <a
      href={`${CARDS}/for/${what}`}
      className="flex min-h-touch items-center justify-center gap-2 rounded-md border border-outline bg-surface-bright px-4 text-label-lg"
    >
      <Stamp aria-hidden className="size-5" />
      Stamp punch card
    </a>
  );
}
