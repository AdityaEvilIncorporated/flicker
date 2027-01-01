import { useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { GUESTS, guestHref, nameOf, PATH, type OnBill } from './model';
import { pointsText } from './words';

/** On a bill: whose it is, and what it brought them. Or one tap to say so. */
export default function BillGuest({ context, canChange }: PartProps) {
  const { billId = '' } = context;
  const { data: ready } = useServer<{ toNote: boolean }>(`${PATH}/ready`);
  const { data } = useServer<OnBill>(`${PATH}/bills/${billId}`, { live: true });
  if (!data || !ready) return null;
  const { guest, earned } = data;
  if (!guest && (!canChange || !ready.toNote)) return null;
  return (
    <a
      href={guest ? guestHref(guest.memberId) : `${GUESTS}/for/${billId}`}
      className="flex min-h-touch items-center justify-center rounded-md border border-outline bg-surface-bright px-4 text-center text-label-lg"
    >
      {!guest
        ? 'Add to a guest’s points'
        : earned > 0
          ? `${nameOf(guest)} got ${pointsText(earned)}`
          : nameOf(guest)}
    </a>
  );
}
