import { Chip } from '@flicker/ui';
import type { ReactNode } from 'react';
import { useLoad } from '../api';
import { LINK_BUTTON, Panel, Ready, Row, Rows } from '../parts';
import type { HomePage, Me } from '../types';
import { count, day, featureName, rupees } from '../words';

const link = (to: string, about: string, words: string) => (
  <a className={LINK_BUTTON} href={`#/${to}`} aria-label={`${words}: ${about}`}>
    {words}
  </a>
);

function Figure({ name, value, to }: { name: string; value: ReactNode; to: string }) {
  return (
    <a
      href={`#/${to}`}
      className="rounded-md border border-outline-variant bg-surface-bright p-4 text-on-surface"
    >
      <span className="block text-caption text-on-surface-variant">{name}</span>
      <span className="block text-headline">{value}</span>
    </a>
  );
}

export function Home({ me }: { me: Me }) {
  const page = useLoad<HomePage>('home');
  const boss = me.level === 'superadmin';
  return (
    <Ready from={page}>
      {(home) => {
        const mayApprove = boss || me.mayApprove;
        const todo = [
          ...(home.faultsOk
            ? []
            : [
                <Row
                  key="faults"
                  title="Several things went wrong lately"
                  text="Someone should look at the fault list"
                  end={link('health', 'fault list', 'Open health')}
                />,
              ]),
          ...home.stopped.map((dockId) => (
            <Row
              key={dockId}
              title={`${featureName(dockId)} is stopped for everyone`}
              text="Restaurants can read their records, and add nothing"
              end={link('prices', featureName(dockId), 'Open')}
            />
          )),
          ...(mayApprove
            ? home.requests.map((r) => (
                <Row
                  key={r.id}
                  title={r.name}
                  text={`Signup request${r.city ? ` from ${r.city}` : ''}, ${day(r.createdAt)}`}
                  end={link(`requests/${r.id}`, r.name, 'Set price')}
                />
              ))
            : []),
          ...home.suspendAdvice.map((a) => (
            <Row
              key={a.restaurantId}
              title={a.name}
              text={`${a.by} recommends to suspend it: ${a.note}`}
              end={link(`restaurants/${a.restaurantId}`, a.name, 'Open')}
            />
          )),
          ...home.trialsEnding.map((t) => (
            <Row
              key={`${t.restaurantId} ${t.dockId}`}
              title={t.name}
              text={`${featureName(t.dockId)}: trial ${new Date(t.trialEndsAt) > new Date() ? 'ends' : 'ended'} ${day(t.trialEndsAt)}`}
              end={link(`restaurants/${t.restaurantId}/features`, t.name, 'Open')}
            />
          )),
        ];
        return (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {mayApprove && (
                <Figure name="Open requests" value={home.requests.length} to="requests" />
              )}
              <Figure name="Active restaurants" value={home.activeRestaurants} to="restaurants" />
              <Figure name="Plans a month" value={rupees(home.totalPaise)} to="restaurants" />
              <Figure
                name="Health"
                value={
                  home.faultsOk ? (
                    <Chip status="ready" label="Good" />
                  ) : (
                    <Chip status="overdue" label="Look now" />
                  )
                }
                to="health"
              />
            </div>
            <Panel title="Needs action">
              {todo.length === 0 ? (
                <p className="text-on-surface-variant">
                  Nothing is waiting. {count(home.activeRestaurants, 'restaurant')} active.
                </p>
              ) : (
                <Rows>{todo}</Rows>
              )}
            </Panel>
            {home.unpaid.length > 0 && (
              <Panel title="Payments due">
                <Rows>
                  {home.unpaid.map((u) => {
                    const since = u.readOnlyFrom !== null && new Date(u.readOnlyFrom) <= new Date();
                    const from =
                      u.readOnlyFrom === null
                        ? 'Owner not told yet'
                        : `Read-only ${since ? 'since' : 'from'} ${day(u.readOnlyFrom)}`;
                    return (
                      <Row
                        key={u.restaurantId}
                        title={u.name}
                        text={`Due ${day(u.dueFrom)}. ${from}`}
                        end={
                          <span className="flex items-center gap-3">
                            {since ? (
                              <Chip status="overdue" label="Read-only" />
                            ) : (
                              <Chip status="billDue" label="Due" />
                            )}
                            {link(`restaurants/${u.restaurantId}/billing`, u.name, 'Open')}
                          </span>
                        }
                      />
                    );
                  })}
                </Rows>
              </Panel>
            )}
            {boss && (
              <Panel title="Public site">
                <Rows>
                  <Row
                    title="Legal pages and business details"
                    text="Privacy, terms and refunds, as visitors read them"
                    end={link('site', 'legal pages', 'Edit')}
                  />
                </Rows>
              </Panel>
            )}
          </div>
        );
      }}
    </Ready>
  );
}
