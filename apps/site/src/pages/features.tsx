import { cx } from '@flicker/ui';
import { PageTitle, PlainLink } from '../parts';

type Feature = { name: string; text: string; ready?: boolean };

/** Move one to ready only when a restaurant can use it. */
const GROUPS: { title: string; features: Feature[] }[] = [
  {
    title: 'At the table',
    features: [
      {
        name: 'Menu',
        text: 'Items, prices, veg and non-veg marks and photos. Upload it from Excel.',
        ready: true,
      },
      {
        name: 'QR ordering',
        text: 'Your diners scan the code on the table, see your menu, send you the order on WhatsApp and call your waiter. Ordering in the app itself comes later.',
        ready: true,
      },
      { name: 'Tables', text: 'Which tables are free, waiting or ready to pay.', ready: true },
    ],
  },
  {
    title: 'In the kitchen',
    features: [
      {
        name: 'Kitchen screen',
        text: 'Tickets by station, with timers and ready alerts.',
        ready: true,
      },
      { name: 'Printing', text: 'Kitchen tickets and bills on thermal printers.' },
    ],
  },
  {
    title: 'At the counter',
    features: [
      { name: 'Orders', text: 'Counter orders, tokens, parcels and a pickup screen.', ready: true },
      {
        name: 'Billing and GST',
        text: 'GST bills, split bills, discounts and refunds.',
        ready: true,
      },
      { name: 'Payments', text: 'Cash, card and UPI QR, with change and part payments.' },
      { name: 'Punch card', text: 'A stamp card for guests who come back.' },
      { name: 'Shifts and cash', text: 'Opening and closing the drawer, and handover.' },
      { name: 'Reports', text: 'What sold, when, and for how much.' },
    ],
  },
];

/** Set out like a printed menu, with the state where the price would be. */
export function FeatureList({ under: Heading }: { under: 'h2' | 'h3' }) {
  return (
    <div className="-mx-4 bg-surface-bright px-4 pt-6 sm:mx-0 sm:rounded-lg sm:px-8 sm:pt-8 sm:pb-4 lg:columns-2 lg:gap-14">
      {GROUPS.map(({ title, features }) => (
        <section key={title} className="mb-8 break-inside-avoid">
          <Heading className="mb-1 figure text-3xl">{title}</Heading>
          <ul>
            {features.map(({ name, text, ready }) => (
              <li key={name} className="py-3">
                <p className="flex items-baseline gap-2">
                  <span
                    className={cx(
                      'text-lg leading-6 font-semibold',
                      !ready && 'text-on-surface-variant',
                    )}
                  >
                    {name}
                  </span>
                  <span
                    aria-hidden
                    className="grow -translate-y-1 border-b-2 border-dotted border-outline-variant"
                  />
                  <span
                    className={
                      ready ? 'text-label-lg text-primary' : 'text-body text-on-surface-variant'
                    }
                  >
                    {ready ? 'Ready' : 'Being built'}
                  </span>
                </p>
                <p className="max-w-prose text-[0.9375rem] leading-5.5 text-on-surface-variant">
                  {text}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function Features() {
  return (
    <div className="grid gap-8 lg:grid-cols-[18rem_1fr] lg:gap-18 lg:pt-6">
      <div className="flex flex-col items-start gap-4">
        <PageTitle title="Features">
          Take only what your outlet needs. Each feature works on its own, except QR ordering, which
          needs Menu. Menu, orders, tables and kitchen keep working when the internet drops.
        </PageTitle>
        <PlainLink href="/pricing">How pricing works</PlainLink>
      </div>
      <FeatureList under="h2" />
    </div>
  );
}
