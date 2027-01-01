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
    <li className={cx('border-b border-outline-variant', !wide && 'lg:hidden')}>
      <a
        href={href}
        className="flex min-h-14 items-center justify-between gap-4 py-3 hover:text-primary"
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
    <section className={cx(!wide && 'lg:hidden')}>
      <h2 className="border-b border-outline-variant pb-2 text-label-lg text-on-surface-variant">
        {title}
      </h2>
      <ul>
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
  const listed = entries.filter((e) => !inBar.has(e.href));
  const of = (group: Entry['screen']['group']) => listed.filter((e) => e.screen.group === group);
  const withCustomers = customers && !notOpen;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      {/* Both stay out of sight until a dock puts an item in them. */}
      <ul
        aria-label="Figures"
        className="hidden flex-wrap justify-between gap-4 rounded-md border border-outline-variant bg-surface-bright p-4 has-[li]:flex"
      >
        <DockSlot name="home.figures" />
      </ul>
      <section aria-labelledby="to-look-at" className="hidden has-[li]:block">
        <h2 id="to-look-at" className="mb-2 text-title">
          To look at
        </h2>
        <ul className="divide-y divide-outline-variant overflow-hidden rounded-md border border-outline-variant bg-surface-bright">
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
        <>
          <List title="Today" entries={of(undefined)} barOnly={barOnly} />
          <List title="Guests" entries={of('guests')} barOnly={barOnly}>
            {withCustomers && <Row href={CUSTOMERS_HASH} title="Customers" />}
          </List>
          <List title="Set up" entries={of('setup')} barOnly={barOnly} />
          {listed.length === 0 && !withCustomers && (
            <p className="text-on-surface-variant">Your screens are in the menu bar.</p>
          )}
        </>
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
