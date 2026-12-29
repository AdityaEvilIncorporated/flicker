import {
  Button,
  Checkbox,
  Chip,
  Dialog,
  Empty,
  Field,
  Select,
  Toggle,
  useToast,
} from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { BackLink, Facts, LINK_BUTTON, Panel, Ready, Row, Rows } from '../parts';
import { goTo } from '../route';
import type { MemberRow, RestaurantRow } from '../types';
import { count } from '../words';

type Level = MemberRow['level'];
const LEVELS: { value: Level; label: string }[] = [
  { value: 'admin', label: 'Admin, with limits' },
  { value: 'superadmin', label: 'Superadmin, everything' },
];

function limitWords(m: MemberRow): string {
  if (m.level === 'superadmin') return 'Everything';
  const can = [
    m.mayApprove && 'approves at set prices',
    m.mayChangePrices && 'changes prices',
    m.mayRecordPayments && 'records payments',
    m.trialDaysMax > 0 && `gives trials up to ${count(m.trialDaysMax, 'day')}`,
  ].filter(Boolean);
  return `${count(m.tenantIds.length, 'restaurant')}, ${can.join(', ') || 'only looks'}`;
}

export function Team() {
  const page = useLoad<{ members: MemberRow[] }>('team');
  const [adding, setAdding] = useState(false);
  return (
    <Ready from={page}>
      {({ members }) => (
        <div className="flex flex-col gap-4">
          <Button className="self-start" onClick={() => setAdding(true)}>
            Add member
          </Button>
          <Panel>
            <Rows>
              {members.map((m) => (
                <Row
                  key={m.userId}
                  title={m.name}
                  text={`${m.email} · ${m.active ? limitWords(m) : 'Left the team'}`}
                  end={
                    <span className="flex items-center gap-3">
                      {m.active && !m.twoStep && (
                        <Chip status="billDue" label="Two-step not set up" />
                      )}
                      <a
                        className={LINK_BUTTON}
                        href={`#/team/${m.userId}`}
                        aria-label={`Open ${m.name}`}
                      >
                        Open
                      </a>
                    </span>
                  }
                />
              ))}
            </Rows>
          </Panel>
          {adding && <Add onClose={() => setAdding(false)} />}
        </div>
      )}
    </Ready>
  );
}

function Add({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  // Made once, so that sending it again does not add a second person.
  const [id] = useState(() => crypto.randomUUID());
  const { busy, run } = useChange();
  const toast = useToast();
  const add = () =>
    run(
      'team',
      {
        id,
        name: name.trim(),
        email: email.trim(),
        level: 'admin',
        mayApprove: false,
        mayChangePrices: false,
        mayRecordPayments: false,
        trialDaysMax: 0,
        tenantIds: [],
      },
      id,
    ).then(
      () => {
        toast(`${name.trim()} can sign in now`);
        goTo(`team/${id}`);
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add member"
      actions={
        <Button
          busy={busy}
          disabled={!name.trim() || !email.includes('@')}
          onClick={() => void add()}
        >
          Add member
        </Button>
      }
    >
      <p>
        They sign in on this page with a code sent to this address. They start with no rights: set
        them on the next page.
      </p>
      <Field
        label="Name"
        maxLength={60}
        data-autofocus
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Email"
        type="email"
        hint="Not one a restaurant owner uses to sign in"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
    </Dialog>
  );
}

export function Member({ id }: { id: string }) {
  const team = useLoad<{ members: MemberRow[] }>('team');
  const restaurants = useLoad<{ restaurants: RestaurantRow[] }>('restaurants');
  return (
    <div className="flex flex-col gap-3">
      <BackLink to="team">Team</BackLink>
      <Ready from={team}>
        {({ members }) => {
          const member = members.find((m) => m.userId === id);
          if (!member) return <Empty title="Not found">This person is not on the team.</Empty>;
          return (
            <Ready from={restaurants}>
              {(all) => <Edit member={member} restaurants={all.restaurants} />}
            </Ready>
          );
        }}
      </Ready>
    </div>
  );
}

function Edit({ member, restaurants }: { member: MemberRow; restaurants: RestaurantRow[] }) {
  const [active, setActive] = useState(member.active);
  const [level, setLevel] = useState(member.level);
  const [mayApprove, setMayApprove] = useState(member.mayApprove);
  const [mayChangePrices, setMayChangePrices] = useState(member.mayChangePrices);
  const [mayRecordPayments, setMayRecordPayments] = useState(member.mayRecordPayments);
  const [days, setDays] = useState(String(member.trialDaysMax));
  const [tenantIds, setTenantIds] = useState(member.tenantIds);
  const { busy, run } = useChange();
  const toast = useToast();
  const trialDaysMax = /^\d{1,3}$/.test(days) && Number(days) <= 365 ? Number(days) : null;
  const save = () =>
    run(`team/${member.userId}`, {
      active,
      level,
      mayApprove,
      mayChangePrices,
      mayRecordPayments,
      trialDaysMax,
      assigned: tenantIds.filter((t) => !member.tenantIds.includes(t)),
      unassigned: member.tenantIds.filter((t) => !tenantIds.includes(t)),
      seen: member.seen,
    }).then(
      () => {
        toast('Saved');
        goTo('team');
      },
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <h2 className="text-headline wrap-anywhere">{member.name}</h2>
      <Panel>
        <Facts
          items={[
            ['Email', member.email],
            ['Two-step sign-in', member.twoStep ? 'Set up' : 'Not set up yet'],
          ]}
        />
        <Toggle
          label="On the team"
          hint="Off ends their access at once. Their name stays in the history."
          checked={active}
          onChange={setActive}
        />
        <Select label="Role" value={level} options={LEVELS} onChange={setLevel} />
      </Panel>
      {level === 'admin' && (
        <>
          <Panel title="Can do">
            <div className="divide-y divide-outline-variant">
              <Toggle
                label="Approve signups at set prices"
                checked={mayApprove}
                onChange={setMayApprove}
              />
              <Toggle
                label="Change prices"
                hint="Not below the lowest price in the price list"
                checked={mayChangePrices}
                onChange={setMayChangePrices}
              />
              <Toggle
                label="Record payments"
                hint="Payments received by UPI, and corrections to them"
                checked={mayRecordPayments}
                onChange={setMayRecordPayments}
              />
              <Field
                className="py-3"
                label="Longest trial in days"
                hint="0 means no trials. One trial for each feature of a restaurant."
                inputMode="numeric"
                value={days}
                error={trialDaysMax === null ? 'Enter 0 to 365' : undefined}
                onChange={(e) => setDays(e.target.value.trim())}
              />
            </div>
          </Panel>
          <Panel title="Cannot do">
            <p>
              Change the price list or the team, stop a feature, or suspend a restaurant. They can
              only recommend to suspend it.
            </p>
          </Panel>
          <Panel title="Restaurants">
            {restaurants.length === 0 ? (
              <p>No restaurants yet.</p>
            ) : (
              <div className="grid max-h-96 gap-x-4 overflow-y-auto sm:grid-cols-2">
                {restaurants.map((r) => (
                  <Checkbox
                    key={r.id}
                    label={r.name}
                    hint={r.city ?? undefined}
                    checked={tenantIds.includes(r.id)}
                    onChange={(on) =>
                      setTenantIds((all) => (on ? [...all, r.id] : all.filter((t) => t !== r.id)))
                    }
                  />
                ))}
              </div>
            )}
          </Panel>
        </>
      )}
      <Button
        className="self-start"
        busy={busy}
        disabled={trialDaysMax === null}
        onClick={() => void save()}
      >
        Save member
      </Button>
    </div>
  );
}
