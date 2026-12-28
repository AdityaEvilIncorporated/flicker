import { Chip, type Status } from '@flicker/ui';
import { ArrowRight, Banknote, LayoutGrid, QrCode, Smartphone, WifiOff, Zap } from 'lucide-react';
import { Card, LinkButton, RowLink } from '../parts';
import type { Settings } from '../settings';

const TABLES: { table: string; status: Status; note: string }[] = [
  { table: 'T-01', status: 'free', note: '4 seats' },
  { table: 'T-02', status: 'newOrder', note: '₹640 · 6 min' },
  { table: 'T-03', status: 'ready', note: '₹1,120 · 14 min' },
  { table: 'T-04', status: 'billDue', note: '₹2,480 · UPI' },
  { table: 'T-05', status: 'seated', note: '2 guests · 3 min' },
  { table: 'T-06', status: 'overdue', note: '₹1,850 · 28 min' },
];

const PLANS = [
  {
    Icon: Smartphone,
    title: 'Made for budget Android phones',
    text: 'Light screens, large tap targets, and light and dark looks for bright patios and dim kitchens.',
  },
  {
    Icon: WifiOff,
    title: 'Keeps going on weak Wi-Fi',
    text: 'Orders and bills will wait on the device and send themselves when the internet returns.',
  },
  {
    Icon: QrCode,
    title: 'UPI QR and GST',
    text: 'Each bill will have a QR code for the exact amount, CGST and SGST shown separately, and Indian number format.',
  },
];

export function Home({ name }: Settings) {
  return (
    <>
      <div className="grid gap-6 lg:grid-cols-2 lg:items-center">
        <div className="flex flex-col items-start gap-4">
          <p className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-3 py-1 text-label text-on-secondary-container">
            <Zap aria-hidden className="size-4" />
            For Indian cafes and restaurants
          </p>
          <h1 className="text-headline lg:text-[2.25rem] lg:leading-11">
            Fast table billing and kitchen flow on any Android phone.
          </h1>
          <p className="text-body-lg text-on-surface-variant">
            We are building {name} to keep floor staff, the kitchen and the billing counter in step,
            even when the Wi-Fi drops. It is not open for signup yet.
          </p>
          <div className="flex w-full flex-col gap-2 sm:flex-row">
            <LinkButton href="/features">
              See what is coming
              <ArrowRight aria-hidden className="size-5" />
            </LinkButton>
            <LinkButton href="/demo" look="secondary">
              Book a demo
            </LinkButton>
          </div>
        </div>

        <Card className="hidden flex-col gap-3 rounded-lg p-6 lg:flex">
          <div>
            <p className="text-title">Design preview: the table view</p>
            <p className="text-body text-on-surface-variant">Made-up tables. Coming soon.</p>
          </div>
          <ul className="grid grid-cols-3 gap-3">
            {TABLES.map((t) => (
              <li
                key={t.table}
                className="flex flex-col gap-2 rounded-md border border-outline-variant p-3"
              >
                <span className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-title">{t.table}</span>
                  <Chip status={t.status} />
                </span>
                <span className="text-body text-on-surface-variant">{t.note}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <ul className="hidden gap-6 lg:grid lg:grid-cols-3">
        {PLANS.map(({ Icon, title, text }) => (
          <li key={title}>
            <Card className="flex h-full flex-col gap-2 p-6">
              <Icon aria-hidden className="size-7 text-primary" />
              <h2 className="text-title">{title}</h2>
              <p className="text-on-surface-variant">{text}</p>
            </Card>
          </li>
        ))}
      </ul>

      <section className="flex flex-col gap-2 lg:hidden">
        <h2 className="text-title">Explore {name}</h2>
        <RowLink href="/features" icon={<LayoutGrid aria-hidden className="size-5" />}>
          Features
        </RowLink>
        <RowLink href="/pricing" icon={<Banknote aria-hidden className="size-5" />}>
          Pricing
        </RowLink>
      </section>
    </>
  );
}
