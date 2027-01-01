import { useDeviceRecords, useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import {
  Go,
  Group,
  Hint,
  Line,
  LIST,
  OfflineNote,
  PAGE,
  SECOND,
  useUnsent,
  Waiting,
} from './common';
import { ChangeDelivery, NewDelivery } from './DeliveryForm';
import { DeliveryPage } from './DeliveryPage';
import {
  BOARD_HREF,
  CASH_HREF,
  DELIVERY_PATH,
  deliveryHref,
  linesText,
  OPEN_PATH,
  PAYOUTS_HREF,
  rupees,
  stageText,
  titleOf,
  unsentAdds,
  whenText,
  type Deliveries,
  type Delivery,
} from './model';

/** What is packed and sent now, and the pages under it. */
export default function BoardScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { can } = useSignedIn();
  const manages = can('deliveries.manage');
  const [page = '', id = '', more = ''] = rest.split('/');
  if (page === 'one' && id !== '') {
    if (more === 'change' && manages && canChange) return <ChangeDelivery key={id} id={id} />;
    return <DeliveryPage key={id} id={id} canChange={canChange} canFinish={canFinish} />;
  }
  if (page === 'new' && manages && canChange) return <NewDelivery />;
  if (page === 'all' && manages) return <Log />;
  return <Board canChange={canChange} manages={manages} />;
}

function Row({ one }: { one: Delivery }) {
  const lines = one.lines.filter((line) => !line.isCancelled);
  const { collectPaise } = one;
  return (
    <Line
      href={deliveryHref(one.id)}
      name={titleOf(one)}
      under={
        one.address ?? (lines.length > 0 ? linesText(lines) : `Taken ${whenText(one.takenAt)}`)
      }
      end={
        collectPaise === undefined
          ? lines.length > 0 || typeof one.address === 'string'
            ? whenText(one.takenAt)
            : undefined
          : collectPaise === 0
            ? 'Paid'
            : `Collect ${rupees(collectPaise)}`
      }
    />
  );
}

function Board({ canChange, manages }: { canChange: boolean; manages: boolean }) {
  const { can } = useSignedIn();
  const { data, error, loadedAt, reload } = useServer<Deliveries>(OPEN_PATH, {
    ...{ live: true, liveEveryMs: 1_000, keep: true },
  });
  const records = useDeviceRecords();
  useUnsent(() => reload());
  const waiting = unsentAdds(records);
  const all = data?.deliveries ?? [];
  const at = (stage: Delivery['stage']) => all.filter((one) => one.stage === stage);
  const group = (title: string, rows: readonly Delivery[]) => (
    <Group title={title} count={rows.length}>
      {rows.map((one) => (
        <Row key={one.id} one={one} />
      ))}
    </Group>
  );
  const riders = [...new Set(at('sent').map((one) => one.rider ?? ''))];
  return (
    <div className={PAGE}>
      <PageHeader title="Deliveries" />
      <OfflineNote since={loadedAt}>
        {manages ? 'You can still add an app’s order.' : 'This may have changed.'}
      </OfflineNote>
      {manages && canChange && (
        <a href={`${BOARD_HREF}/new`} className={`${SECOND} self-start`}>
          Add a delivery
        </a>
      )}
      <Group title="On this device only" count={waiting.length}>
        {waiting.map((one) => (
          <Line
            key={one.id}
            name={`${one.app.name} ${one.app.number}`}
            under="Sends when the internet is back"
            end={rupees(one.totalPaise)}
          />
        ))}
      </Group>
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          {data.deliveries.length === 0 && waiting.length === 0 && (
            <Empty title="Nothing to deliver right now">
              {manages ? 'Orders for delivery show here.' : 'What you pack shows here.'}
            </Empty>
          )}
          {data.total > data.deliveries.length && (
            <Hint>
              The oldest {data.deliveries.length} of {data.total} are shown.
            </Hint>
          )}
          {group('To pack', at('new'))}
          {group('Ready to go', at('packed'))}
          {group('Came back', at('came_back'))}
          {riders.map((name) => (
            <div key={name}>
              {group(
                `With ${name}`,
                at('sent').filter((one) => (one.rider ?? '') === name),
              )}
            </div>
          ))}
        </>
      )}
      {manages && (
        <ul aria-label="More" className={LIST}>
          <Go href={`${BOARD_HREF}/all`}>All deliveries</Go>
          <Go href={CASH_HREF}>Riders’ cash</Go>
          {can('reports.view') && <Go href={PAYOUTS_HREF}>App payouts</Go>}
        </ul>
      )}
    </div>
  );
}

const STEP = 50;
function Log() {
  const [limit, setLimit] = useState(STEP);
  const { data, error, reload } = useServer<Deliveries & { next: string | null }>(
    `${DELIVERY_PATH}/deliveries?limit=${limit}`,
    { live: true, liveEveryMs: 3_000 },
  );
  const [older, setOlder] = useState<string>();
  return (
    <div className={PAGE}>
      <PageHeader title="All deliveries" back={BOARD_HREF} />
      {older !== undefined ? (
        <Older after={older} onBack={() => setOlder(undefined)} />
      ) : !data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.total === 0 ? (
        <Empty title="No deliveries yet" />
      ) : (
        <>
          <Rows deliveries={data.deliveries} />
          {data.next !== null && (
            <Button
              look="secondary"
              onClick={() => (limit < 200 ? setLimit(200) : setOlder(data.next ?? undefined))}
            >
              Show older
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function Older({ after, onBack }: { after: string; onBack: () => void }) {
  const [from, setFrom] = useState(after);
  const { data, error, reload } = useServer<Deliveries & { next: string | null }>(
    `${DELIVERY_PATH}/deliveries?limit=200&after=${from}`,
  );
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const { next } = data;
  return (
    <>
      <Button look="secondary" onClick={onBack}>
        Back to the newest
      </Button>
      <Rows deliveries={data.deliveries} />
      {next !== null && (
        <Button look="secondary" onClick={() => setFrom(next)}>
          Show older
        </Button>
      )}
    </>
  );
}

const Rows = ({ deliveries }: { deliveries: readonly Delivery[] }) => (
  <ul aria-label="Deliveries" className={LIST}>
    {deliveries.map((one) => (
      <Line
        key={one.id}
        href={deliveryHref(one.id)}
        name={titleOf(one)}
        under={`${stageText(one)}, ${whenText(one.takenAt)}`}
        end={rupees(one.totalPaise ?? 0)}
      />
    ))}
  </ul>
);
