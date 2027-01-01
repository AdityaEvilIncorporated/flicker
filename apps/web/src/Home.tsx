import {
  Contain,
  DockSlot,
  navEntries,
  ScreenNow,
  type Entry,
  type Role,
} from '@flicker/dock-sdk/ui';
import { Chip, cx, Empty } from '@flicker/ui';
import { lazy, Suspense, type ReactNode } from 'react';
import { CUSTOMERS_HASH } from './customers/format';

const OwnerAsks = lazy(() => import('./OwnerAsks'));

function Row({
  href,
  title,
  wide = true,
  children,
}: {
  href: string;
  title: string;
  /** False: a wide screen has it in its sidebar. */
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={cx(!wide && 'lg:hidden')}>
      <a
        href={href}
        className="flex min-h-14 items-center justify-between gap-4 px-4 py-3 hover:bg-surface-low"
      >
        <span className="text-label-lg">{title}</span>
        <span className="text-right text-on-surface-variant">{children}</span>
      </a>
    </li>
  );
}

function List({
  title,
  entries,
  barOnly,
  children,
}: {
  title: string;
  entries: readonly Entry[];
  /** In the bar of a wide screen, so listed on a phone only. */
  barOnly?: ReadonlySet<string>;
  children?: ReactNode;
}) {
  if (entries.length === 0 && !children) return null;
  const wide = Boolean(children) || entries.some((e) => !barOnly?.has(e.href));
  return (
    <section className={cx('lg:mb-6 lg:break-inside-avoid', !wide && 'lg:hidden')}>
      <h2 className="pb-2 text-title">{title}</h2>
      <ul className="panel-rows divide-y divide-outline-variant">
        {entries.map(({ dock, screen, href }) => (
          <Row key={href} href={href} title={screen.title} wide={!barOnly?.has(href)}>
            {dock.state === 'stopped' ? (
              <Chip status="overdue" label="Stopped" />
            ) : dock.state === 'read_only' ? (
              <Chip status="overdue" label="Read-only" />
            ) : (
              <ScreenNow dock={dock} screen={screen} />
            )}
          </Row>
        ))}
        {children}
      </ul>
    </section>
  );
}

/** What a person should look at, and the ways to what the bar does not have. */
export function Home({
  entries,
  past,
  role,
  customers,
  ownDevice,
  notOpen,
}: {
  entries: readonly Entry[];
  past: readonly Entry[];
  role: Role;
  /** Whether this person may use the customer list. */
  customers: boolean;
  /** The owner, signed in by email on their own browser. */
  ownDevice: boolean;
  /** Nothing works, which is so until the owner has agreed to the price. */
  notOpen: boolean;
}) {
  // The bar cannot say that a screen is stopped, so that one is listed here too.
  const bar = navEntries(entries).filter((e) => e.dock.state !== 'stopped');
  const inBar = new Set(bar.filter((e) => !e.wideOnly).map((e) => e.href));
  const barOnly = new Set(bar.filter((e) => e.wideOnly).map((e) => e.href));
  // What is set once is in Settings, out of the way of the day's work.
  const listed = entries.filter((e) => !inBar.has(e.href) && e.screen.group !== 'setup');
  const of = (group: Entry['screen']['group']) => listed.filter((e) => e.screen.group === group);
  const withCustomers = customers && !notOpen;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 lg:mx-0 lg:max-w-4xl">
      {/* Both stay out of sight until a dock puts an item in them. */}
      <ul
        aria-label="Figures"
        className="hidden flex-wrap justify-between gap-4 panel p-4 has-[li]:flex"
      >
        <DockSlot name="home.figures" />
      </ul>
      <section aria-labelledby="to-look-at" className="hidden has-[li]:block">
        <h2 id="to-look-at" className="mb-2 text-title">
          To look at
        </h2>
        <ul className="panel-rows divide-y divide-outline-variant">
          <DockSlot name="home.needs" />
        </ul>
      </section>

      {role === 'owner' && (
        // Without internet, or if it cannot load, the rest of Home still works.
        <Contain fallback={null}>
          <Suspense fallback={null}>
            <OwnerAsks ownDevice={ownDevice} />
          </Suspense>
        </Contain>
      )}
      {entries.length > 0 || withCustomers ? (
        <div className="flex flex-col gap-6 lg:-mb-6 lg:block lg:columns-2 lg:gap-8">
          <List title="Today" entries={of(undefined)} barOnly={barOnly} />
          <List title="Guests" entries={of('guests')} barOnly={barOnly}>
            {withCustomers && <Row href={CUSTOMERS_HASH} title="Customers" />}
          </List>
          <List title="Money" entries={of('money')} barOnly={barOnly} />
          <List title="Team" entries={of('team')} barOnly={barOnly} />
          <List title="Stock" entries={of('stock')} barOnly={barOnly} />
          {listed.length === 0 && !withCustomers && (
            <p className="text-on-surface-variant">Your screens are in the menu bar.</p>
          )}
        </div>
      ) : (
        <Empty title="Nothing here yet">
          {notOpen && !ownDevice
            ? 'Screens appear once the owner has signed in with their email and agreed to the features and price.'
            : 'Screens appear as features are switched on.'}
        </Empty>
      )}

      <List title="Switched off" entries={past} />
    </div>
  );
}
