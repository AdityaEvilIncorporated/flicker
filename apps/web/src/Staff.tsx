import {
  DocksProvider,
  findScreen,
  landing,
  menuEntries,
  navEntries,
  pastEntries,
  type DockSwitch,
  type DockUi,
  type Role,
} from '@flicker/dock-sdk/ui';
import { AppShell, Loading, type NavItem } from '@flicker/ui';
import { House, Users } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { CUSTOMERS_HASH, parseCustomerRoute } from './customers/format';
import { DockPage } from './DockPage';
import { Home } from './Home';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';
import type { Person } from './session';

const CustomersPage = lazy(() => import('./customers/CustomersPage'));

const ROLE_NAMES: Record<Role, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen',
};

/** Everything after sign-in. Mounted afresh for each person. */
export function Staff({
  uis,
  person,
  switches,
  hash,
}: {
  uis: readonly DockUi[];
  person: Person;
  switches: readonly DockSwitch[];
  hash: string;
}) {
  const { role, permissions } = person;
  const entries = menuEntries(uis, switches, role);
  const past = pastEntries(uis, switches, role);
  const customerRoute = parseCustomerRoute(hash);
  const found =
    customerRoute !== null ? ({ kind: 'none' } as const) : findScreen(uis, switches, role, hash);
  const canUseCustomers = permissions.includes('customers.use');

  // Some roles start on their own work. Only with an empty address, so Home still goes home.
  const [start] = useState(() => (window.location.hash ? undefined : landing(entries, role)));
  useEffect(() => {
    if (start) window.location.replace(start.href);
  }, [start]);

  const nav: NavItem[] = [
    {
      label: 'Home',
      href: '#/',
      icon: <House aria-hidden className="size-5" />,
      current: customerRoute === null && found.kind === 'none',
    },
    ...(canUseCustomers
      ? [
          {
            label: 'Customers',
            href: CUSTOMERS_HASH,
            icon: <Users aria-hidden className="size-5" />,
            current: customerRoute !== null,
          },
        ]
      : []),
    ...navEntries(entries).map(({ screen, href }) => ({
      label: screen.title,
      href,
      icon: <screen.icon aria-hidden className="size-5" />,
      current: found.kind === 'screen' && found.entry.href === href,
    })),
  ];

  const title =
    customerRoute !== null
      ? customerRoute.kind === 'details'
        ? 'Customer details'
        : 'Customers'
      : found.kind === 'screen'
        ? found.entry.screen.title
        : person.name;
  return (
    <DocksProvider value={{ uis, switches, role }}>
      <AppShell
        title={title}
        {...(title === ROLE_NAMES[role] ? {} : { subtitle: ROLE_NAMES[role] })}
        nav={nav}
        status={<SyncBadge />}
      >
        <OfflineWarnings />
        {customerRoute !== null ? (
          <Suspense fallback={<Loading />}>
            <CustomersPage hash={hash} permissions={permissions} kind={person.kind} />
          </Suspense>
        ) : found.kind === 'screen' ? (
          <DockPage entry={found.entry} rest={found.rest} switches={switches} />
        ) : (
          <Home entries={entries} past={past} />
        )}
      </AppShell>
    </DocksProvider>
  );
}
