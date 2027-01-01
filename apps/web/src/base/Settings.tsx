import { callServer, type DockSwitch, type Entry } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import type { ReactNode } from 'react';
import type { Person } from '../session';
import { AddDevice } from './AddDevice';
import { DeviceSetup, Devices } from './Devices';
import { Features } from './Features';
import { MyPin } from './MyPin';
import { LinkRow, LIST, Page } from './parts';
import AgreementPages from '../agreement/AgreementPages';
import { LegalPage } from '../legal/LegalPage';
import { manages } from './roles';
import { Security } from './Security';
import { StaffRoles } from './StaffRoles';
import { PlanPage } from '../setup/PlanPage';
import { PayPages } from '../pay/PayPages';

export interface SettingsProps {
  person: Person;
  switches: readonly DockSwitch[];
  /** What this person may set up in the features that are on. */
  setup: readonly Entry[];
  /** The part of the address after `#/settings/`. */
  page: string;
  /** What follows the page, such as one entry of the agreement. */
  rest: string;
  onChanged: () => Promise<unknown>;
  onSwitch: () => void;
  onLock: () => void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="pb-2 text-heading">{title}</h2>
      <ul className={LIST}>{children}</ul>
    </section>
  );
}

/** Everything about staff, devices, features and sign-in. Loaded only when opened. */
export default function Settings(props: SettingsProps) {
  const { person, switches, setup, page, rest, onChanged, onSwitch, onLock } = props;
  const { role, staffId } = person;
  const owner = role === 'owner';
  // Signed in by email on their own browser, not by PIN on a shared device.
  const away = staffId === undefined;
  // One set of features serves all outlets.
  const features = person.permissions.includes('docks.manage');

  if (page === 'staff' && manages(role)) return <StaffRoles person={person} />;
  if (page === 'devices' && manages(role)) return <Devices away={away} onChanged={onChanged} />;
  if (page === 'add-device' && owner && away) return <AddDevice />;
  if (page === 'device-setup' && away) return <DeviceSetup onDone={onChanged} />;
  if (page === 'features' && features) {
    return <Features switches={switches} onChanged={onChanged} />;
  }
  if (page === 'plan' && owner && away) return rest ? <PayPages rest={rest} /> : <PlanPage />;
  if (page === 'agreement' && owner && away) return <AgreementPages rest={rest} />;
  if (page === 'legal' && owner) return <LegalPage />;
  if (page === 'security' && owner) return <Security away={away} onSignedOut={onChanged} />;
  if (page === 'pin' && staffId !== undefined) return <MyPin staffId={staffId} />;

  const signOut = async () => {
    await callServer('/api/auth/sign-out', { method: 'POST', body: {}, signInStep: true }).catch(
      () => undefined,
    );
    await onChanged();
  };

  return (
    <Page back="#/">
      {manages(role) && (
        <Section title="Restaurant">
          <LinkRow href="#/settings/staff" title="Staff and roles" />
          <LinkRow href="#/settings/devices" title="Devices" />
          {features && <LinkRow href="#/settings/features" title="Features" />}
          {owner && away && (
            <LinkRow href="#/settings/plan" title="Your plan" note="Features, trial and price" />
          )}
          {owner && away && (
            <LinkRow
              href="#/settings/agreement"
              title="Your agreement"
              note="What you agreed to, and when"
            />
          )}
          {owner && (
            <LinkRow
              href="#/settings/legal"
              title="Legal details"
              note="Name and address, GST and FSSAI numbers"
            />
          )}
          {person.permissions.includes('reports.view') && (
            <LinkRow href="#/activity" title="Activity log" />
          )}
          {owner && <LinkRow href="#/data" title="Download my data" />}
        </Section>
      )}
      {(setup.length > 0 || (owner && away)) && (
        <Section title="Set up">
          {owner && away && <LinkRow href="#/setup" title="Before the first guest" />}
          {setup.map(({ dock, screen, href }) => {
            const note =
              dock.state === 'stopped'
                ? 'Stopped'
                : dock.state === 'read_only'
                  ? 'Read-only'
                  : screen.hint;
            return <LinkRow key={href} href={href} title={screen.title} {...(note && { note })} />;
          })}
        </Section>
      )}
      <Section title="You and this device">
        {!away && <LinkRow href="#/settings/pin" title="Change my PIN" />}
        {owner && <LinkRow href="#/settings/security" title="Security" />}
        {away && (
          <LinkRow
            href="#/settings/device-setup"
            title="Use this browser for staff"
            note="Staff sign in here with their PIN"
          />
        )}
        <LinkRow href="#/alerts" title="Alerts" />
        {!away && <LinkRow href="#/records" title="On this device" note="Waiting, send and scan" />}
        <LinkRow href="#/install" title="Add to home screen" />
        {manages(role) && <LinkRow href="#/update" title="App update" />}
      </Section>
      {away ? (
        <Button look="secondary" block onClick={() => void signOut()}>
          Sign out
        </Button>
      ) : (
        <>
          <Button look="secondary" block onClick={onSwitch}>
            Switch staff
          </Button>
          <Button look="secondary" block onClick={onLock}>
            Lock screen
          </Button>
        </>
      )}
    </Page>
  );
}
