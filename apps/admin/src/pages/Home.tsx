import type { ReactNode } from 'react';
import { useLoad } from '../api';
import { OrderingSwitch } from '../OrderingSwitch';
import { LINK, Ready, Row, Rows } from '../parts';
import type { HomePage, Me } from '../types';
import { usePaymentRows } from './Online';
import { count, day, dayAndTime, featureName, rupees, stopWords } from '../words';

const link = (to: string, about: string, words: string) => (
  <a className={LINK} href={`#/${to}`} aria-label={`${words}: ${about}`}>
    {words}
  </a>
);

function Figure({ name, value, to }: { name: string; value: ReactNode; to: string }) {
  return (
    <a href={`#/${to}`} className="flex items-baseline justify-between gap-3 px-4 py-3 sm:block">
      <span className="block text-on-surface-variant">{name}</span>
      <span className="figure text-heading sm:block sm:text-headline">{value}</span>
    </a>
  );
}

/** Rows on one white sheet. */
const Lines = ({ children }: { children: ReactNode }) => (
  <div className="panel-rows px-4">
    <Rows>{children}</Rows>
  </div>
);

export function Home({ me }: { me: Me }) {
  const page = useLoad<HomePage>('home');
  const payments = usePaymentRows();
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
          ...(home.backupsOk
            ? []
            : [
                <Row
                  key="backups"
                  title="No good backup for a day"
                  text="Someone should look at why"
                  end={link('health', 'backups', 'Open health')}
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
          ...(home.ordering.everywhere && !boss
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
                  text={`${r.city ? `${r.city}, asked` : 'Asked'} on ${day(r.createdAt)}`}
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
          ...payments,
          ...home.unpaid.map((u) => {
            const since = u.readOnlyFrom !== null && new Date(u.readOnlyFrom) <= new Date();
            const then =
              u.readOnlyFrom === null
                ? 'Owner not told yet'
                : `Read-only ${since ? 'since' : 'from'} ${day(u.readOnlyFrom)}`;
            return (
              <Row
                key={`unpaid ${u.restaurantId}`}
                title={u.name}
                text={`Payment due ${day(u.dueFrom)}. ${then}`}
                end={link(`restaurants/${u.restaurantId}/billing`, u.name, 'Open')}
              />
            );
          }),
        ];
        const requests = mayApprove ? home.requests.length : 0;
        return (
          <div className="flex flex-col gap-8">
            <section>
              <h2 className="mb-3 text-headline">
                {todo.length === 0
                  ? 'Nothing is waiting'
                  : todo.length > requests
                    ? `${count(todo.length, 'thing')} ${todo.length === 1 ? 'needs' : 'need'} you`
                    : `${count(requests, 'restaurant')} ${requests === 1 ? 'is' : 'are'} waiting for a price`}
              </h2>
              {todo.length > 0 && <Lines>{todo}</Lines>}
            </section>
            <div className="panel-rows divide-y divide-outline-variant sm:grid sm:grid-cols-3 sm:divide-y-0">
              <Figure name="Active restaurants" value={home.activeRestaurants} to="restaurants" />
              <Figure name="Plans a month" value={rupees(home.totalPaise)} to="restaurants" />
              <Figure
                name="Server and backups"
                value={home.faultsOk && home.backupsOk ? 'Working' : 'Look now'}
                to="health"
              />
            </div>
            {(boss || mayApprove) && (
              <Lines>
                {mayApprove && (
                  <Row
                    title="Messages"
                    text="From the forms on the public site"
                    end={link('messages', 'all messages', 'Open')}
                  />
                )}
                {boss && (
                  <>
                    <Row
                      title={`Ordering in the app is ${home.ordering.everywhere ? 'off' : 'on'}`}
                      text={
                        home.ordering.everywhere
                          ? stopWords(home.ordering.everywhere)
                          : 'For every restaurant'
                      }
                      end={
                        <OrderingSwitch
                          path="ordering"
                          everyone
                          off={home.ordering.everywhere !== null}
                          onDone={page.reload}
                        />
                      }
                    />
                    <Row
                      title="Ways to pay"
                      text="Autopay and single payments of restaurants to us"
                      end={link('ways', 'ways to pay', 'Open')}
                    />
                    <Row
                      title="Legal pages and business details"
                      text="As visitors read them"
                      end={link('site', 'legal pages', 'Edit')}
                    />
                  </>
                )}
              </Lines>
            )}
          </div>
        );
      }}
    </Ready>
  );
}
