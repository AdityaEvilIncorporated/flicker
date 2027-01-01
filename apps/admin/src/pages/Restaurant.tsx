import { Button, Chip, Empty, Tabs, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { MessageLimit } from '../MessageLimit';
import { OrderingSwitch } from '../OrderingSwitch';
import {
  BackLink,
  Facts,
  LegalFacts,
  Panel,
  Ready,
  ReasonButton,
  Row,
  Rows,
  StatusChip,
} from '../parts';
import type { SentLine } from '../plan';
import { goTo } from '../route';
import type { Entry, Me, PrivateData, RestaurantPage } from '../types';
import {
  actionWords,
  clock,
  day,
  dayAndTime,
  featureName,
  paidFor,
  rupees,
  stopWords,
} from '../words';
import { Agreements } from './Agreements';
import { Billing } from './Billing';
import { PlanEditor } from './PlanEditor';

export function Restaurant({ id, tab, me }: { id: string; tab: string | undefined; me: Me }) {
  const page = useLoad<RestaurantPage>(`restaurants/${id}`);
  const [visit, setVisit] = useState<string>();
  const { busy, run } = useChange();
  const toast = useToast();
  const boss = me.level === 'superadmin';
  return (
    <div className="flex flex-col gap-3">
      <BackLink to="restaurants">Restaurants</BackLink>
      <Ready from={page}>
        {(r) => {
          const mayPlan =
            (boss || me.mayApprove || me.mayChangePrices) &&
            (r.status === 'active' || r.status === 'suspended');
          const save = (lines: SentLine[], openSeen: Record<string, number>, pricePaise: number) =>
            run(`restaurants/${id}/plan`, {
              lines,
              seen: r.seen,
              openSeen,
              setup: { pricePaise, seen: r.setup.seen },
            }).then(
              () => {
                toast('Saved');
                page.reload();
                return true;
              },
              (error: unknown) => {
                toast(wordsFor(error), { failed: true });
                return false;
              },
            );
          const remove = (dockIds: string[], lastDay: string | null) =>
            run(`restaurants/${id}/removals`, { dockIds, lastDay }).then(
              () => {
                toast('Saved');
                page.reload();
                return true;
              },
              (error: unknown) => {
                toast(wordsFor(error), { failed: true });
                return false;
              },
            );
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-headline wrap-anywhere">{r.name}</h2>
                <StatusChip
                  status={r.status}
                  onTrial={r.lines.some(
                    (l) => l.trialEndsAt && new Date(l.trialEndsAt) > new Date(),
                  )}
                />
              </div>
              <Tabs
                label={r.name}
                value={tab ?? 'overview'}
                onChange={(to) => goTo(`restaurants/${id}/${to}`)}
                tabs={[
                  {
                    id: 'overview',
                    label: 'Overview',
                    content: <Overview r={r} me={me} onChange={page.reload} />,
                  },
                  ...(mayPlan
                    ? [
                        {
                          id: 'features',
                          label: 'Features and prices',
                          content: (
                            <PlanEditor
                              // A saved change starts the form again from what is there now.
                              key={[r.seen, r.setup.seen, ...r.lines.map((l) => l.lastDay)].join()}
                              me={me}
                              restaurant={r.name}
                              lines={r.lines}
                              list={r.list}
                              setup={r.setup}
                              setupList={r.setupList}
                              stopped={r.stopped}
                              action="Save changes"
                              busy={busy}
                              restaurantId={id}
                              onSave={save}
                              onRemove={remove}
                            />
                          ),
                        },
                      ]
                    : []),
                  {
                    id: 'billing',
                    label: 'Billing',
                    content: (
                      <Billing
                        id={id}
                        mayRecord={
                          (boss || me.mayRecordPayments) &&
                          (r.status === 'active' || r.status === 'suspended')
                        }
                        mayExtend={boss}
                      />
                    ),
                  },
                  { id: 'agreement', label: 'Agreement', content: <Agreements id={id} /> },
                  {
                    id: 'private',
                    label: 'Private data',
                    content:
                      visit === undefined ? (
                        <Empty
                          title="Private data is closed"
                          action={
                            <ReasonButton
                              label="View private data"
                              path={`restaurants/${id}/visits`}
                              body={(reason) => ({ reason })}
                              done="Open for 30 minutes"
                              onDone={setVisit}
                            >
                              You can look but not change anything. The visit is saved in the
                              history with your name, and the restaurant sees that someone looked.
                            </ReasonButton>
                          }
                        >
                          Outlets, devices, staff and activity open only with a reason.
                        </Empty>
                      ) : (
                        <Private id={id} visit={visit} onEnd={() => setVisit(undefined)} />
                      ),
                  },
                  { id: 'history', label: 'History', content: <History id={id} /> },
                ]}
              />
            </>
          );
        }}
      </Ready>
    </div>
  );
}

function Overview({ r, me, onChange }: { r: RestaurantPage; me: Me; onChange: () => void }) {
  const { busy, run } = useChange();
  const toast = useToast();
  const path = `restaurants/${r.id}`;
  const because = (reason: string) => ({ reason });
  const boss = me.level === 'superadmin';
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <Facts
          items={[
            ['City', r.city ?? 'Not given'],
            ['A month', rupees(r.nowPaise)],
            ...(r.afterTrialsPaise !== r.nowPaise
              ? ([['After trials', rupees(r.afterTrialsPaise)]] as [string, string][])
              : []),
            ['Signed up', day(r.createdAt)],
          ]}
        />
      </Panel>
      {(r.status === 'active' || r.status === 'suspended') && (
        <Panel title="Ordering in the app">
          <Rows>
            {r.ordering.everywhere && (
              <Row
                title={`Off for every restaurant since ${dayAndTime(r.ordering.everywhere.since)}`}
                text={stopWords(r.ordering.everywhere)}
                end={<Chip status="overdue" label="Off" />}
              />
            )}
            {r.ordering.here && (
              <Row
                title={`Off here since ${dayAndTime(r.ordering.here.since)}`}
                text={stopWords(r.ordering.here)}
                end={<Chip status="overdue" label="Off" />}
              />
            )}
            {!r.ordering.here && !r.ordering.everywhere && (
              <Row
                title="On"
                text="Table and takeaway orders from diners’ phones"
                end={<Chip status="ready" label="On" />}
              />
            )}
          </Rows>
          {(r.ordering.here ?? r.ordering.everywhere) && (
            <p className="mb-2">The menu, WhatsApp orders and waiter calls go on.</p>
          )}
          {boss && (
            <OrderingSwitch
              path={`${path}/ordering`}
              off={r.ordering.here !== null}
              onDone={onChange}
            />
          )}
        </Panel>
      )}
      {(r.status === 'active' || r.status === 'suspended') && (
        <MessageLimit
          key={r.messages.limit}
          id={r.id}
          messages={r.messages}
          boss={boss}
          onDone={onChange}
        />
      )}
      <Panel title="Legal details">
        <LegalFacts legal={r.legal} />
      </Panel>
      {r.suspendAdvice && (
        <Panel title="Recommended to suspend">
          <p className="wrap-anywhere">
            {r.suspendAdvice.by}, {dayAndTime(r.suspendAdvice.at)}: {r.suspendAdvice.note}
          </p>
          {boss && (
            <Button
              className="mt-3"
              look="secondary"
              busy={busy}
              onClick={() =>
                run(`${path}/suspend-advice/close`).then(onChange, (e: unknown) =>
                  toast(wordsFor(e), { failed: true }),
                )
              }
            >
              Do not suspend
            </Button>
          )}
        </Panel>
      )}
      <Panel title="Features">
        {r.lines.length === 0 ? (
          <p>No features.</p>
        ) : (
          <Rows>
            {r.lines.map((l) => (
              <Row
                key={l.dockId}
                title={featureName(l.dockId)}
                text={
                  l.trialEndsAt
                    ? `Trial until ${day(l.trialEndsAt)}`
                    : `${l.kind === 'free' ? 'Free' : rupees(l.pricePaise)} since ${day(l.since)}`
                }
                end={<FeatureChip line={l} stopped={r.stopped.includes(l.dockId)} />}
              />
            ))}
          </Rows>
        )}
      </Panel>
      <div className="flex flex-wrap gap-2">
        {boss && r.status === 'active' && (
          <ReasonButton
            label="Suspend restaurant"
            look="danger"
            path={`${path}/suspend`}
            body={because}
            done="Suspended"
            onDone={onChange}
          >
            Its owner and staff are signed out at once and cannot work until you open it again. All
            records are kept.
          </ReasonButton>
        )}
        {boss && r.status === 'suspended' && (
          <ReasonButton
            label="Open again"
            path={`${path}/restore`}
            body={because}
            done="Open again"
            onDone={onChange}
          >
            The owner and staff can sign in again at once.
          </ReasonButton>
        )}
        {!boss && r.status === 'active' && r.suspendAdvice === null && (
          <ReasonButton
            label="Recommend to suspend"
            path={`${path}/suspend-advice`}
            body={because}
            done="A superadmin will see it"
            onDone={onChange}
          >
            Nothing changes for the restaurant. A superadmin decides.
          </ReasonButton>
        )}
      </div>
    </div>
  );
}

function FeatureChip({
  line,
  stopped,
}: {
  line: RestaurantPage['lines'][number];
  stopped: boolean;
}) {
  if (stopped) return <Chip status="overdue" label="Stopped" />;
  if (line.trialEndsAt && new Date(line.trialEndsAt) <= new Date()) {
    return <Chip status="paid" label="Read-only" />;
  }
  return line.on ? <Chip status="ready" label="On" /> : <Chip status="free" label="Off" />;
}

function History({ id }: { id: string }) {
  const page = useLoad<{ entries: Entry[] }>(`restaurants/${id}/history`);
  return (
    <Ready from={page}>
      {({ entries }) =>
        entries.length === 0 ? (
          <Empty title="Nothing yet">What the team does with this restaurant appears here.</Empty>
        ) : (
          <Panel>
            <Rows>
              {entries.map((e) => (
                <Row
                  key={e.id}
                  title={actionWords(e.action)}
                  text={[priceWords(e), e.note, `By ${e.by ?? 'someone'}`]
                    .filter(Boolean)
                    .join('. ')}
                  end={
                    <span className="text-caption text-on-surface-variant">{dayAndTime(e.at)}</span>
                  }
                />
              ))}
            </Rows>
          </Panel>
        )
      }
    </Ready>
  );
}

type PlanDetails = {
  lines?: { dock: string; kind: string; paise: number }[];
  totalPaise?: { from: number; to: number };
  setupPaise?: { from: number; to: number };
};
function priceWords({ action, details }: Entry): string {
  if (action === 'messages.limit_changed') {
    const { from, to } = details as { from: number; to: number };
    return `${from} to ${to} a month`;
  }
  const paid = details as { paise?: number; setupPaise?: number; from?: string; to?: string };
  if (paid.paise !== undefined) {
    const what = paidFor(paid.setupPaise ?? 0, paid.from, paid.to);
    return what === '' ? rupees(paid.paise) : `${rupees(paid.paise)} for ${what}`;
  }
  const { until, lastDay, docks } = details as {
    until?: string;
    lastDay?: string;
    docks?: string[];
  };
  if (until) return `Until ${day(until)}`;
  if (docks) {
    const names = docks.map(featureName).join(', ');
    return lastDay ? `${names}, last day ${day(lastDay)}` : names;
  }
  const { lines, totalPaise, setupPaise } = details as PlanDetails;
  if (!lines || !totalPaise) return '';
  const each = lines.map(({ dock, kind, paise }) => {
    const name = featureName(dock);
    if (kind === 'removed') return `${name} removed`;
    if (kind === 'free') return `${name} free`;
    return `${name} ${kind === 'trial' ? 'trial, then ' : ''}${rupees(paise)}`;
  });
  return [
    each.join(', '),
    each.length > 0 && `${rupees(totalPaise.from)} to ${rupees(totalPaise.to)} a month`,
    setupPaise && `Setup ${rupees(setupPaise.from)} to ${rupees(setupPaise.to)}`,
  ]
    .filter(Boolean)
    .join('. ');
}

const ROLES: Record<string, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen',
};

function Private({ id, visit, onEnd }: { id: string; visit: string; onEnd: () => void }) {
  const page = useLoad<PrivateData>(`restaurants/${id}/private/${visit}`);
  const until = page.data?.until;
  // Closes by itself, so that nothing stays on a screen someone walked away from.
  useEffect(() => {
    if (until === undefined) return undefined;
    const timer = setTimeout(onEnd, Math.max(0, new Date(until).getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [until, onEnd]);
  return (
    <Ready from={page}>
      {(found) => (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>Read-only, open until {clock(found.until)}.</p>
            <Button look="secondary" onClick={onEnd}>
              Close private data
            </Button>
          </div>
          <Panel title="Outlets">
            {found.outlets.length === 0 ? (
              <p>None.</p>
            ) : (
              found.outlets.map((o) => o.name).join(', ')
            )}
          </Panel>
          <Panel title="Devices">
            {found.devices.length === 0 ? (
              <p>None.</p>
            ) : (
              <Rows>
                {found.devices.map((d) => (
                  <Row
                    key={d.id}
                    title={d.name}
                    text={d.lastSeenAt ? `Last used ${dayAndTime(d.lastSeenAt)}` : 'Not used yet'}
                  />
                ))}
              </Rows>
            )}
          </Panel>
          <Panel title="Staff">
            {found.staff.length === 0 ? (
              <p>None.</p>
            ) : (
              <Rows>
                {found.staff.map((s) => (
                  <Row
                    key={s.id}
                    title={s.name}
                    text={`${ROLES[s.role] ?? s.role}${s.active ? '' : ', left'}`}
                  />
                ))}
              </Rows>
            )}
          </Panel>
          <Panel title="Latest activity">
            {found.activity.length === 0 ? (
              <p>None.</p>
            ) : (
              <Rows>
                {found.activity.map((a) => (
                  <Row
                    key={a.id}
                    title={actionWords(a.action)}
                    text={[
                      a.name ?? (a.kind === 'platform' ? 'Our team' : 'Owner'),
                      a.amountPaise !== null ? rupees(a.amountPaise) : '',
                    ]
                      .filter(Boolean)
                      .join(', ')}
                    end={
                      <span className="text-caption text-on-surface-variant">
                        {dayAndTime(a.at)}
                      </span>
                    }
                  />
                ))}
              </Rows>
            )}
          </Panel>
        </div>
      )}
    </Ready>
  );
}
