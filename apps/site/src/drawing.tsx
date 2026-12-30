import { cx } from '@flicker/ui';
import type { ReactNode } from 'react';

/** The mark: a cafe table seen from the side. `text-primary` or another text colour sets it. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cx('shrink-0', className)}>
      <rect x="2" y="7" width="28" height="5" rx="1.5" fill="currentColor" />
      <path
        d="M16 12V24M8 27.5C12 26.5 14.5 25.5 16 23C17.5 25.5 20 26.5 24 27.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The same mark for the browser tab, where the page's colours do not reach. */
export const MARK_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="2" y="7" width="28" height="5" rx="1.5" fill="#0f766e"/><path d="M16 12V24M8 27.5C12 26.5 14.5 25.5 16 23C17.5 25.5 20 26.5 24 27.5" fill="none" stroke="#0f766e" stroke-width="3.4" stroke-linecap="round"/></svg>',
)}`;

function Chair({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 46 90" aria-hidden className={cx('h-49 w-25 shrink-0', className)}>
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 4C0 22 5 36 8 48H38M10 48L5 88M36 48L41 88M8 67H39" />
        <path d="M6 14C10 18 10 30 8 40" strokeWidth="1.4" />
      </g>
    </svg>
  );
}

function Screen({
  title,
  className,
  children,
}: {
  title: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cx(
        'flex shrink-0 flex-col overflow-hidden rounded-lg border-5 border-on-surface bg-surface p-3 text-[0.6875rem] leading-4',
        className,
      )}
    >
      <p className="text-body font-bold">{title}</p>
      {children}
    </div>
  );
}

function Dish({ name, price, egg = false }: { name: string; price: string; egg?: boolean }) {
  const colour = egg ? 'border-secondary text-secondary' : 'border-on-ready text-on-ready';
  return (
    <div className="flex items-center gap-1.5 border-t border-outline-variant py-2">
      <span className={cx('grid size-3 shrink-0 place-items-center border', colour)}>
        <span className="size-1.5 rounded-full bg-current" />
      </span>
      <span className="grow">
        <span className="block font-semibold">{name}</span>
        {price}
      </span>
      <span className="rounded-sm border border-outline px-2 py-0.5 font-semibold text-primary">
        Add
      </span>
    </div>
  );
}

function GuestScreen() {
  return (
    <Screen title="Menu" className="h-80 w-41 lg:w-45">
      <p className="mb-3 text-on-surface-variant">Table 4</p>
      <p className="font-semibold">Dosa</p>
      <Dish name="Masala dosa" price="₹140" />
      <Dish name="Egg dosa" price="₹160" egg />
      <p className="pt-1 font-semibold">Drinks</p>
      <Dish name="Filter coffee" price="₹45" />
      <p className="mt-auto flex justify-between rounded-sm bg-primary p-2 font-semibold text-on-primary">
        <span>Your order</span>
        <span>₹325</span>
      </p>
    </Screen>
  );
}

const TICKETS = [
  { table: 'T4', time: '1 min', items: ['2 × Masala dosa', '1 × Filter coffee'], next: 'Start' },
  { table: 'T5', time: '8 min', items: ['1 × Egg dosa', '2 × Idli'], next: 'Ready' },
  { table: 'T1', time: 'Late 4 min', items: ['1 × Pongal'], next: 'Ready', late: true },
];

function KitchenScreen() {
  return (
    <Screen title="Kitchen" className="hidden h-67 w-100 lg:flex">
      <div className="flex items-start gap-2 pt-2">
        {TICKETS.map(({ table, time, items, next, late }) => (
          <div
            key={table}
            className={cx(
              'flex-1 rounded-sm border bg-surface-bright p-2.5',
              late ? 'border-error' : 'border-outline-variant',
            )}
          >
            <p className="flex items-baseline justify-between">
              <span className="text-body-lg font-bold">{table}</span>
              <span className={late ? 'font-semibold text-error' : 'text-on-surface-variant'}>
                {time}
              </span>
            </p>
            {items.map((item) => (
              <p key={item} className="mt-1.5 border-t border-outline-variant pt-1.5 font-semibold">
                {item}
              </p>
            ))}
            <p className="mt-2.5 rounded-sm bg-primary p-1.5 text-center font-semibold text-on-primary">
              {next}
            </p>
          </div>
        ))}
      </div>
    </Screen>
  );
}

const FLOOR = [
  { table: 'T1', state: 'Bill due', note: '₹640', look: 'bg-bill-due text-on-bill-due' },
  { table: 'T2', state: 'Seated', note: '4 guests', look: 'bg-seated text-on-seated' },
  { table: 'T3', state: 'Free', note: '4 seats', look: 'border border-outline' },
  { table: 'T4', state: 'New', note: '₹325', look: 'bg-new-order text-on-new-order' },
  { table: 'T5', state: 'Ready', note: '2 dishes', look: 'bg-ready text-on-ready' },
  { table: 'T6', state: 'Free', note: '2 seats', look: 'border border-outline' },
  { table: 'T7', state: 'Free', note: '4 seats', look: 'border border-outline' },
  { table: 'T8', state: 'Seated', note: '2 guests', look: 'bg-seated text-on-seated' },
];

function FloorScreen() {
  return (
    <Screen title="Floor" className="h-80 w-41 lg:w-45">
      <p className="mb-2.5 text-on-surface-variant">Main hall</p>
      <div className="grid grid-cols-2 gap-1.5">
        {FLOOR.map(({ table, state, note, look }) => (
          <div key={table} className={cx('h-14 rounded-sm p-1.5', look)}>
            <p className="flex items-baseline justify-between font-semibold">
              <span className="text-label">{table}</span>
              <span className="text-[0.5625rem]">{state}</span>
            </p>
            <p className="pt-1 text-[0.625rem]">{note}</p>
          </div>
        ))}
      </div>
    </Screen>
  );
}

function Said({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <li className={className}>
      <span className="block text-body-lg font-semibold">{title}</span>
      <span className="block text-body text-on-surface-variant lg:text-label-lg lg:font-normal">
        {children}
      </span>
    </li>
  );
}

/** A cafe table with our own screens on it, all showing one order of table 4. */
export function TableOfScreens() {
  return (
    <div className="-mx-4 overflow-hidden lg:mx-auto lg:w-full lg:max-w-5xl">
      <div
        aria-hidden
        className="flex items-end justify-center gap-3 lg:justify-between lg:px-24 xl:px-28"
      >
        <GuestScreen />
        <KitchenScreen />
        <FloorScreen />
      </div>
      <div aria-hidden className="h-3 bg-primary lg:mx-18 lg:h-4 lg:rounded-sm" />
      <div className="relative lg:flex lg:justify-between lg:border-b-2 lg:border-outline-variant">
        <Chair className="hidden lg:-mt-4 lg:block" />
        <svg
          viewBox="0 0 160 178"
          aria-hidden
          className="absolute left-1/2 hidden h-44.5 w-40 -translate-x-1/2 lg:block"
        >
          <path
            d="M80 0V160M10 175C42 166 68 166 80 152C92 166 118 166 150 175"
            fill="none"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </svg>
        <ul className="flex justify-center gap-3 pt-3 lg:absolute lg:inset-x-0 lg:top-5">
          <Said title="A guest orders" className="w-41 lg:absolute lg:left-24 lg:w-52 xl:left-28">
            They scan the code and order on WhatsApp.
          </Said>
          <Said
            title="The kitchen cooks"
            className="hidden lg:absolute lg:left-78 xl:left-86 lg:block lg:w-40"
          >
            T4 is on the board.
          </Said>
          <Said title="The waiter sees it" className="w-41 lg:absolute lg:right-24 lg:w-52">
            T4 turns yellow on the floor.
          </Said>
        </ul>
        <Chair className="hidden -scale-x-100 lg:-mt-4 lg:block" />
      </div>
    </div>
  );
}
