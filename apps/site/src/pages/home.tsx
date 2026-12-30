import { Chip, type Status } from '@flicker/ui';
import {
  ArrowRight,
  Banknote,
  LayoutGrid,
  Smartphone,
  ToggleRight,
  Wrench,
  Zap,
} from 'lucide-react';
import { Card, LinkButton, RowLink } from '../parts';
import { signupUrl, type Settings } from '../settings';

/** Made-up tables, only to show the six states. */
const TABLES: { table: string; status: Status; note: string }[] = [
  { table: 'Table 1', status: 'free', note: 'Nobody seated' },
  { table: 'Table 2', status: 'newOrder', note: 'Order just sent' },
  { table: 'Table 3', status: 'ready', note: 'Food to collect' },
  { table: 'Table 4', status: 'billDue', note: 'Waiting to pay' },
  { table: 'Table 5', status: 'seated', note: 'Not ordered yet' },
  { table: 'Table 6', status: 'overdue', note: 'Needs a visit' },
];

const PLANS = [
  {
    Icon: Smartphone,
    title: 'Nothing to install',
    text: 'It runs in the browser of the phones and computers you have.',
  },
  {
    Icon: ToggleRight,
    title: 'Switch features on and off',
    text: 'Take only the features you need, and change them later.',
  },
  {
    Icon: Wrench,
    title: 'Set up without code',
    text: 'Add your menu, tables and staff yourself, from a phone or a computer.',
  },
];

export function Home(settings: Settings) {
  const { name } = settings;
  const signup = signupUrl(settings);
  return (
    <>
      <div className="grid gap-6 lg:grid-cols-2 lg:items-center">
        <div className="flex flex-col items-start gap-4">
          <p className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-3 py-1 text-label text-on-secondary-container">
            <Zap aria-hidden className="size-4" />
            Restaurant software for India
          </p>
          <h1 className="text-headline lg:text-[2.25rem] lg:leading-11">
            Take only the features your restaurant needs.
          </h1>
          <p className="text-body-lg text-on-surface-variant">
            {name} is for cafes and restaurants in India. Menu, orders, tables and kitchen are
            ready.
            {signup && ' Sign-up is open, and we approve each restaurant by hand.'}
          </p>
          <div className="flex w-full flex-col gap-2 sm:flex-row">
            {signup && <LinkButton href={signup}>Sign up</LinkButton>}
            <LinkButton href="/features" look={signup ? 'secondary' : 'primary'}>
              See the features
              <ArrowRight aria-hidden className="size-5" />
            </LinkButton>
          </div>
        </div>

        <Card className="hidden flex-col gap-3 rounded-lg p-6 lg:flex">
          <div>
            <p className="text-title">The table view</p>
            <p className="text-body text-on-surface-variant">An example, with made-up tables.</p>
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
