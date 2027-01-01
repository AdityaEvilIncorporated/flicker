import {
  DeviceProvider,
  DockSlot,
  DocksProvider,
  findScreen,
  forOneOutlet,
  landing,
  leaveTo,
  leaveWish,
  menuEntries,
  navEntries,
  pastEntries,
  replacePage,
  type DockSwitch,
  type DockUi,
} from '@flicker/dock-sdk/ui';
import { AppShell, Button, Loading, type NavItem } from '@flicker/ui';
import { Users } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { AgreementGate } from './agreement/AgreementGate';
import { useHeld } from './base/hold';
import { peekResume, setResume } from './base/resume';
import { PinScreen } from './base/PinScreen';
import { ROLE_NAMES } from './base/roles';
import { recordsRoute } from './base-records/route';
import { namesFromServer, namesOffline, type PinChoices } from './base/sign-in';
import { parseCustomerRoute } from './customers/format';
import { DockPage } from './DockPage';
import { Home } from './Home';
import { deviceFor } from './offline/dock-device';
import { OfflineWarnings, SyncBadge } from './offline/SyncBadge';
import { OutletChoice, useOutlet } from './outlet';
import type { Outlet, Person } from './session';
import { barPlace, follow, savedTrail, saveTrail, wayBack } from './way-back';

const CustomersPage = lazy(() => import('./customers/CustomersPage'));
const Settings = lazy(() => import('./base/Settings'));
const SetupPage = lazy(() => import('./setup/SetupPage'));
const RecordsPages = lazy(() => import('./base-records/RecordsPages'));

/** Everything after sign-in. Mounted afresh for each person. */
export function Staff({
  uis: allUis,
  person,
  switches: current,
  outlets,
  orderingOff,
  kitchenScreen,
  hash,
  reload,
  lock,
}: {
  uis: readonly DockUi[];
  person: Person;
  switches: readonly DockSwitch[];
  outlets?: readonly Outlet[] | undefined;
  orderingOff: boolean;
  kitchenScreen: boolean;
  hash: string;
  reload: () => Promise<unknown>;
  lock: () => void;
}) {
  const { role, permissions } = person;
  const ofOne = person.outletId !== undefined;
  const uis = useMemo(() => (ofOne ? forOneOutlet(allUis) : allUis), [ofOne, allUis]);
  const held = useHeld();
  const [trail, setTrail] = useState(() => savedTrail(hash));
  const [pressed, setPressed] = useState<string>();
  useEffect(() => saveTrail(trail), [trail]);
  // Approved while the owner fills something in: nothing works until they agree to the price, and
  // the page they are on stays as it was until then, with what they typed.
  const [prepared] = useState(person.preparing === true ? current : undefined);
  // Agreed to nothing yet. One stopped for everyone says so before anything else.
  const notOpen =
    current.some((s) => s.state === 'unapproved') &&
    current.every((s) => s.state === 'unapproved' || s.state === 'stopped');
  const switches = notOpen && prepared !== undefined ? prepared : current;
  const entries = menuEntries(uis, switches, role);
  if (trail.hash !== hash) {
    const inBar = navEntries(entries).some((e) => !e.wideOnly && e.href === hash);
    setTrail(follow(trail, hash, inBar || pressed === hash));
    setPressed(undefined);
  }
  const past = pastEntries(uis, switches, role);
  const canUseCustomers = permissions.includes('customers.use');
  const customerRoute = canUseCustomers ? parseCustomerRoute(hash) : null;
  const records = recordsRoute(hash);
  const found =
    customerRoute !== null || records
      ? ({ kind: 'none' } as const)
      : findScreen(uis, switches, role, hash);
  const preparing = person.preparing === true;
  const atSettings =
    customerRoute === null ? /^#\/settings(?:\/([a-z-]*)(?:\/([a-z0-9/-]*))?)?$/.exec(hash) : null;
  // Until the restaurant is open there is only what can be prepared: "Back" leads to the list too.
  const settings = preparing && atSettings?.[1] !== 'staff' ? null : atSettings;
  const ownDevice = role === 'owner' && person.staffId === undefined;
  const setup = ownDevice && !settings && (preparing || /^#\/setup(\/|$)/.test(hash));
  const atList = setup && found.kind === 'none' && !hash.startsWith('#/setup/');
  // Settings, customers and what all outlets share are about no outlet.
  const screen = found.kind === 'screen' ? found.entry.screen : undefined;
  const away = customerRoute !== null || records !== undefined || settings !== null || setup;
  const place = useOutlet(
    person.id.split('/')[0] ?? '',
    outlets,
    screen?.allOutlets === true ||
      screen?.acrossOutlets === 'itself' ||
      (screen === undefined && away)
      ? 'none'
      : screen?.acrossOutlets === true
        ? 'across'
        : 'one',
  );
  // The names to choose from while someone else takes over the device.
  const [switching, setSwitching] = useState<PinChoices>();
  const startSwitching = () =>
    void namesFromServer()
      .catch(namesOffline)
      .then((names) => names && setSwitching(names));

  // Some roles start on their own work. Only with an empty address, so Home still goes home.
  // After a PIN on a locked kitchen screen, that board comes first, for whoever may open it.
  const [start] = useState(() => {
    const resume = peekResume();
    const wanted = resume && findScreen(uis, switches, role, resume.href);
    if (wanted?.kind === 'screen') return wanted.entry;
    // Whoever takes over the device does not stay on a page that only the one before may open.
    const notMine =
      (hash.startsWith('#/d/') && found.kind === 'none') ||
      (!canUseCustomers && parseCustomerRoute(hash) !== null);
    return window.location.hash && !notMine ? undefined : landing(entries, role);
  });
  useEffect(() => {
    const resume = peekResume();
    if (resume) leaveWish(resume.dockId, resume.wish);
    setResume(undefined);
    if (start) replacePage(start.href);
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
      current: !records && found.kind === 'none' && !settings,
    },
    ...navEntries(preparing ? [] : entries).map(({ screen, href, wideOnly }) => ({
      label: screen.title,
      href,
      wideOnly,
      current: found.kind === 'screen' && barPlace(trail) === href,
    })),
    ...(preparing
      ? []
      : [
          {
            label: 'Settings',
            href: '#/settings',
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
              : ownDevice
                ? 'Home'
                : person.name;

  // What a dock does on every page, such as the sound of a new ticket.
  const always = (
    <DockSlot key={place.drawnFor} name={kitchenScreen ? 'app.kitchen-screen' : 'app.always'} />
  );

  const page =
    customerRoute !== null ? (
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
          rest={settings[2] ?? ''}
          onChanged={reload}
          onSwitch={startSwitching}
          onLock={lock}
        />
      </Suspense>
    ) : found.kind === 'screen' ? (
      <DockPage
        key={place.drawnFor}
        entry={found.entry}
        rest={found.rest}
        switches={switches}
        role={role}
        closed={place.chosen?.closed === true}
      />
    ) : setup ? (
      <Suspense fallback={<Loading />}>
        <SetupPage preparing={preparing} page={hash.slice('#/setup/'.length)} />
      </Suspense>
    ) : (
      <Home
        key={place.drawnFor}
        entries={entries}
        past={past}
        role={role}
        customers={canUseCustomers}
        ownDevice={ownDevice}
        notOpen={notOpen}
      />
    );

  const docks = { uis, switches, role, person: signedIn, orderingOff };
  if (switching) {
    return (
      <AppShell title="Switch staff" status={<SyncBadge />}>
        <DocksProvider value={docks}>{always}</DocksProvider>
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
    <DocksProvider value={docks}>
      <DeviceProvider value={device}>
        {always}
        <AppShell
          title={title}
          // Who is signed in is said once, on Home.
          {...(!ownDevice && title === person.name && title !== ROLE_NAMES[role]
            ? { subtitle: ROLE_NAMES[role] }
            : {})}
          onLeave={leaveTo}
          onNav={setPressed}
          nav={held ? [] : nav}
          wayBack={(head) => {
            if (held) return undefined;
            // While preparing, only the request is above the list.
            if (preparing && atList)
              return typeof head?.back === 'function' ? head.back : undefined;
            return wayBack(trail, head);
          }}
          status={
            <div className="flex shrink-0 items-center gap-2">
              {outlets !== undefined && place.shows !== 'none' && (
                <OutletChoice outlets={outlets} place={place} />
              )}
              <SyncBadge link={!held} />
              {person.staffId !== undefined && (
                <Button
                  look="quiet"
                  icon={<Users aria-hidden className="size-5" />}
                  className="gap-0 px-3 text-on-surface! sm:gap-2"
                  onClick={startSwitching}
                >
                  <span className="sr-only sm:not-sr-only">Switch</span>
                </Button>
              )}
            </div>
          }
        >
          <OfflineWarnings />
          <AgreementGate
            active={ownDevice && !preparing && !settings}
            home={customerRoute === null && !records && found.kind === 'none' && !setup}
            onAgreed={() => void reload()}
          >
            {page}
          </AgreementGate>
        </AppShell>
      </DeviceProvider>
    </DocksProvider>
  );
}
