import { Contain, DockSlot, type Entry, type Role } from '@flicker/dock-sdk/ui';
import { Chip, Empty } from '@flicker/ui';
import { ChevronDown, ChevronRight, ContactRound } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { CUSTOMERS_HASH } from './customers/format';

const OwnerAsks = lazy(() => import('./OwnerAsks'));

const ROW =
  'flex min-h-16 items-center gap-3 px-4 py-3 -outline-offset-2 hover:bg-surface-container';

const LIST =
  'divide-y divide-outline-variant overflow-hidden rounded-md border border-outline-variant bg-surface-bright';

function Entries({
  entries,
  customers = false,
}: {
  entries: readonly Entry[];
  customers?: boolean;
}) {
  return (
    <ul className={LIST}>
      {entries.map(({ dock, screen, href }) => {
        const Icon = screen.icon;
        return (
          <li key={href}>
            <a href={href} className={ROW}>
              <Icon aria-hidden className="size-5 shrink-0 text-primary" />
              <span className="min-w-0 grow">
                <span className="block text-title">{screen.title}</span>
                {screen.hint && (
                  <span className="block text-on-surface-variant">{screen.hint}</span>
                )}
              </span>
              {dock.state === 'stopped' && <Chip status="overdue" label="Stopped" />}
              {dock.state === 'read_only' && <Chip status="overdue" label="Read-only" />}
              <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
            </a>
          </li>
        );
      })}
      {customers && (
        <li>
          <a href={CUSTOMERS_HASH} className={ROW}>
            <ContactRound aria-hidden className="size-5 shrink-0 text-primary" />
            <span className="min-w-0 grow">
              <span className="block text-title">Customers</span>
              <span className="block text-on-surface-variant">Names, and who may be messaged</span>
            </span>
            <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
          </a>
        </li>
      )}
    </ul>
  );
}

/** Figures, what a person should look at, and the ways into each dock. The docks fill all three. */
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
  const rare = entries.filter((e) => e.screen.more?.includes(role));
  const daily = entries.filter((e) => !rare.includes(e));
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5">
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
      {daily.length > 0 || (customers && !notOpen) ? (
        <Entries entries={daily} customers={customers && !notOpen} />
      ) : rare.length > 0 ? null : (
        <Empty title="Nothing here yet">
          {notOpen && !ownDevice
            ? 'Screens appear once the owner has signed in with their email and agreed to the features and price.'
            : 'Screens appear as features are switched on.'}
        </Empty>
      )}

      {rare.length > 0 && (
        <details className="group" open={daily.length === 0}>
          <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between px-4 text-label-lg [&::-webkit-details-marker]:hidden">
            More
            <ChevronDown aria-hidden className="size-5 group-open:rotate-180" />
          </summary>
          <Entries entries={rare} />
        </details>
      )}

      {past.length > 0 && (
        <section aria-labelledby="switched-off">
          <h2 id="switched-off" className="mb-2 text-title">
            Switched off
          </h2>
          <Entries entries={past} />
        </section>
      )}
    </div>
  );
}
