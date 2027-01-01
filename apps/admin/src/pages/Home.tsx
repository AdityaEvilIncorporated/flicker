import { Chip } from '@flicker/ui';
import type { ReactNode } from 'react';
import { useLoad } from '../api';
import { OrderingSwitch } from '../OrderingSwitch';
import { LINK_BUTTON, Panel, Ready, Row, Rows } from '../parts';
import type { HomePage, Me } from '../types';
import { PaymentsThatNeedYou } from './Online';
import { count, day, dayAndTime, featureName, rupees, stopWords } from '../words';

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
          ...(home.ordering.everywhere
            ? [
                <Row
                  key="ordering"
                  title="Ordering in the app is off for everyone"
                  text={`Since ${dayAndTime(home.ordering.everywhere.since)}`}
                />,
              ]
            : []),
          ...home.ordering.restaurants.map((r) => (
            <Row
              key={`ordering ${r.id}`}
              title={`Ordering in the app is off for ${r.name}`}
              text={`Since ${dayAndTime(r.since)}`}
              end={link(`restaurants/${r.id}`, r.name, 'Open')}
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
          ...(mayApprove && home.messages > 0
            ? [
                <Row
                  key="messages"
                  title={count(home.messages, 'new message')}
                  text="From the forms on the public site"
                  end={link('messages', 'messages', 'Open')}
                />,
              ]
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
            <PaymentsThatNeedYou />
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
              <Panel title="Every restaurant">
                <Rows>
                  <Row
                    title="Ordering in the app"
                    text={
                      home.ordering.everywhere
                        ? stopWords(home.ordering.everywhere)
                        : 'Table and takeaway orders from diners’ phones'
                    }
                    end={
                      home.ordering.everywhere ? (
                        <Chip status="overdue" label="Off" />
                      ) : (
                        <Chip status="ready" label="On" />
                      )
                    }
                  />
                </Rows>
                <OrderingSwitch
                  path="ordering"
                  everyone
                  off={home.ordering.everywhere !== null}
                  onDone={page.reload}
                />
              </Panel>
            )}
            {boss && (
              <Panel title="Payments">
                <Rows>
                  <Row
                    title="Ways to pay"
                    text="Autopay and single payments of restaurants to us"
                    end={link('ways', 'ways to pay', 'Open')}
                  />
                </Rows>
              </Panel>
            )}
            {mayApprove && (
              <Panel title="Messages">
                <Rows>
                  <Row
                    title="From the public site"
                    text="Contact, demo, pricing and help"
                    end={link('messages', 'all messages', 'Open')}
                  />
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
