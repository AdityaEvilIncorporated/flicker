import {
  Armchair,
  Banknote,
  ChefHat,
  ClipboardList,
  Printer,
  QrCode,
  ReceiptText,
  Stamp,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { Card, ComingSoon, LinkButton, PageTitle } from '../parts';

/** In build order (specs/release.md). Move one to ready only when it can be used. */
const DOCKS = [
  {
    name: 'Menu',
    Icon: UtensilsCrossed,
    text: 'Items, prices, veg and non-veg marks, photos and Excel upload.',
  },
  {
    name: 'QR ordering',
    Icon: QrCode,
    text: 'Your diners order from you on their own phone and call your waiter.',
  },
  {
    name: 'Orders',
    Icon: ClipboardList,
    text: 'Counter orders, tokens, parcels and a pickup screen.',
  },
  {
    name: 'Tables',
    Icon: Armchair,
    text: 'A floor view showing which tables are free, waiting or due.',
  },
  {
    name: 'Kitchen screen',
    Icon: ChefHat,
    text: 'Tickets by station, preparation timers and ready alerts.',
  },
  { name: 'Punch card', Icon: Stamp, text: 'A digital stamp card for returning guests.' },
  {
    name: 'Billing and GST',
    Icon: ReceiptText,
    text: 'GST bills, split bills, discounts and refunds.',
  },
  { name: 'Payments', Icon: Wallet, text: 'Cash, card and UPI QR, with change and part payments.' },
  { name: 'Printing', Icon: Printer, text: 'Kitchen tickets and bills on thermal printers.' },
  {
    name: 'Shifts and cash',
    Icon: Banknote,
    text: 'Open and close the drawer, petty cash and handover.',
  },
];

export function Features() {
  return (
    <>
      <PageTitle title="Features">
        Take only what your outlet needs. Each feature will work on its own, except QR ordering,
        which needs Menu. None of them is ready yet.
      </PageTitle>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
        {DOCKS.map(({ name, Icon, text }) => (
          <li key={name}>
            <Card className="flex h-full flex-col gap-2">
              <span className="flex items-center justify-between gap-2">
                <Icon aria-hidden className="size-5 text-primary" />
                <ComingSoon />
              </span>
              <h2 className="text-title">{name}</h2>
              <p className="text-on-surface-variant">{text}</p>
            </Card>
          </li>
        ))}
      </ul>
      <LinkButton href="/pricing" className="self-stretch sm:self-start">
        Ask about pricing
      </LinkButton>
    </>
  );
}
