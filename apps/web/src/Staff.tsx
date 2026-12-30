import {
  DeviceProvider,
  DocksProvider,
  findScreen,
  landing,
  menuEntries,
  navEntries,
  pastEntries,
  type DockSwitch,
  type DockUi,
} from '@flicker/dock-sdk/ui';
import { AppShell, Button, Loading, type NavItem } from '@flicker/ui';
import { ContactRound, House, Settings as Gear, Users } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useHeld } from './base/hold';
import { PinScreen } from './base/PinScreen';
import { ROLE_NAMES } from './base/roles';
import { recordsRoute } from './base-records/route';
import { namesFromServer, namesOffline, type PinChoices } from './base/sign-in';
import { CUSTOMERS_HASH, parseCustomerRoute } from './customers/format';
import { DockPage } from './DockPage';
import { Home } from './Home';
import { deviceFor } from './offline/dock-device';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';
import type { Person } from './session';

const CustomersPage = lazy(() => import('./customers/CustomersPage'));
const Settings = lazy(() => import('./base/Settings'));
const SetupPage = lazy(() => import('./setup/SetupPage'));
const RecordsPages = lazy(() => import('./base-records/RecordsPages'));

/** Everything after sign-in. Mounted afresh for each person. */
export function Staff({
  uis,
  person,
  switches,
  hash,
  reload,
  lock,
}: {
  uis: readonly DockUi[];
  person: Person;
  switches: readonly DockSwitch[];
  hash: string;
  reload: () => Promise<unknown>;
  lock: () => void;
}) {
  const { role, permissions } = person;
  const held = useHeld();
  const entries = menuEntries(uis, switches, role);
  const past = pastEntries(uis, switches, role);
  const customerRoute = parseCustomerRoute(hash);
  const records = recordsRoute(hash);
  const found =
    customerRoute !== null || records
      ? ({ kind: 'none' } as const)
      : findScreen(uis, switches, role, hash);
  const canUseCustomers = permissions.includes('customers.use');
  const preparing = person.preparing === true;
  const atSettings = customerRoute === null ? /^#\/settings(?:\/([a-z-]*))?$/.exec(hash) : null;
  // Until the restaurant is open there is only what can be prepared: "Back" leads to the list too.
  const settings = preparing && atSettings?.[1] !== 'staff' ? null : atSettings;
  const ownDevice = role === 'owner' && person.staffId === undefined;
  const setup = ownDevice && !settings && (preparing || hash === '#/setup');
  // The names to choose from while someone else takes over the device.
  const [switching, setSwitching] = useState<PinChoices>();
  const startSwitching = () =>
    void namesFromServer()
      .catch(namesOffline)
      .then((names) => names && setSwitching(names));

  // Some roles start on their own work. Only with an empty address, so Home still goes home.
  const [start] = useState(() => (window.location.hash ? undefined : landing(entries, role)));
  useEffect(() => {
    if (start) window.location.replace(start.href);
  }, [start]);

  const { id, staffId } = person;
  // Bound to this person: what a screen of theirs still does later is not saved as the next one's.
  const device = useMemo(() => (staffId === undefined ? undefined : deviceFor(staffId)), [staffId]);
  const signedIn = useMemo(
    () => ({ key: id, permissions, ...(staffId === undefined ? {} : { staffId }) }),
    [id, permissions, staffId],
  );

  const nav: NavItem[] = [
    {
      label: preparing ? 'Set up' : 'Home',
      href: '#/',
      icon: <House aria-hidden className="size-5" />,
      current: customerRoute === null && !records && found.kind === 'none' && !settings,
    },
    ...(canUseCustomers && !preparing
      ? [
          {
            label: 'Customers',
            href: CUSTOMERS_HASH,
            icon: <ContactRound aria-hidden className="size-5" />,
            current: customerRoute !== null,
          },
        ]
      : []),
    ...navEntries(preparing ? [] : entries).map(({ screen, href }) => ({
      label: screen.title,
      href,
      icon: <screen.icon aria-hidden className="size-5" />,
      current: found.kind === 'screen' && found.entry.href === href,
    })),
    ...(preparing
      ? []
      : [
          {
            label: 'Settings',
            href: '#/settings',
            icon: <Gear aria-hidden className="size-5" />,
            current: settings !== null || records !== undefined,
          },
        ]),
  ];

  const title =
    customerRoute !== null
      ? customerRoute.kind === 'details'
        ? 'Customer details'
        : 'Customers'
      : records
        ? records.title
        : settings
          ? 'Settings'
          : found.kind === 'screen'
            ? found.entry.screen.title
            : setup
              ? 'Set up'
              : person.name;

  if (switching) {
    return (
      <AppShell title="Switch staff" status={<SyncBadge />}>
        <PinScreen
          choices={switching}
          onCancel={() => setSwitching(undefined)}
          onSignedIn={async () => {
            await reload();
            // Still here only if the same person signed in again.
            setSwitching(undefined);
          }}
        />
      </AppShell>
    );
  }
  return (
    <DocksProvider value={{ uis, switches, role, person: signedIn }}>
      <DeviceProvider value={device}>
        <AppShell
          title={title}
          {...(title === ROLE_NAMES[role] ? {} : { subtitle: ROLE_NAMES[role] })}
          nav={held ? [] : nav}
          status={
            <div className="flex shrink-0 items-center gap-2">
              <SyncBadge link={!held} />
              {person.staffId !== undefined && (
                <Button
                  look="secondary"
                  icon={<Users aria-hidden className="size-5" />}
                  className="gap-0 px-3 sm:gap-2 sm:px-4"
                  onClick={startSwitching}
                >
                  <span className="sr-only sm:not-sr-only">Switch</span>
                </Button>
              )}
            </div>
          }
        >
          <OfflineWarnings />
          {customerRoute !== null ? (
            <Suspense fallback={<Loading />}>
              <CustomersPage
                hash={hash}
                permissions={permissions}
                kind={person.staffId !== undefined ? 'staff' : 'owner'}
              />
            </Suspense>
          ) : records ? (
            <Suspense fallback={<Loading />}>
              <RecordsPages route={records} person={person} />
            </Suspense>
          ) : settings ? (
            <Suspense fallback={<Loading />}>
              <Settings
                person={person}
                switches={switches}
                page={settings[1] ?? ''}
                onChanged={reload}
                onSwitch={startSwitching}
                onLock={lock}
              />
            </Suspense>
          ) : found.kind === 'screen' ? (
            <DockPage entry={found.entry} rest={found.rest} switches={switches} />
          ) : setup ? (
            <Suspense fallback={<Loading />}>
              <SetupPage preparing={preparing} />
            </Suspense>
          ) : (
            <Home entries={entries} past={past} owner={role === 'owner'} ownDevice={ownDevice} />
          )}
        </AppShell>
      </DeviceProvider>
    </DocksProvider>
  );
}
