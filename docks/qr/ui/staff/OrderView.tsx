import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Field, PracticeNote, Select, useToast } from '@flicker/ui';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { ChangeLines, totalAfter, waitingChange, wasConfirmedAtTable } from '../changes';
import { taxWord } from '../tax';
import { Header, Stale, useAction, useMe, useNow, useOnline, Waiting, Warning } from './common';
import { EditOrder } from './EditOrder';
import { ManagerPin } from './ManagerPin';
import {
  amountText,
  choiceText,
  lineTitle,
  liveLines,
  ORDERS_HREF,
  problemLine,
  problemsOf,
  QR_PATH,
  rupees,
  type Order,
  type Problem,
  type Stage,
} from './model';
import { stageWords, WaitingChip } from './OrderList';

const REJECT_REASONS = [
  { value: 'Sold out', label: 'Sold out' },
  { value: 'Kitchen is closed', label: 'Kitchen is closed' },
  { value: 'Nobody at the table', label: 'Nobody at the table' },
  { value: 'Sent twice', label: 'Sent twice' },
  { value: '', label: 'Something else' },
] as const;

const NEXT: Partial<Record<Stage, { stage: Stage; label: string }>> = {
  accepted: { stage: 'preparing', label: 'Preparing' },
  preparing: { stage: 'ready', label: 'Ready' },
  ready: { stage: 'served', label: 'Served' },
};

export function OrderView({
  orderId,
  editing,
  canChange,
  canFinish,
}: {
  orderId: string;
  editing: boolean;
  canChange: boolean;
  canFinish: boolean;
}) {
  const { data, error, reload } = useServer<{ order: Order; mayDecide: boolean }>(
    `${QR_PATH}/orders/${orderId}`,
    { live: true },
  );
  const me = useMe();
  const online = useOnline();
  const now = useNow();
  const toast = useToast();
  const { run, busy } = useAction(() => reload());
  const [problems, setProblems] = useState<readonly Problem[]>([]);
  /** Every new price staff have said yes to, so that a second change does not undo the first. */
  const [prices, setPrices] = useState<ReadonlyMap<string, Problem>>(new Map());
  const [rejecting, setRejecting] = useState(false);

  if (!data) {
    return (
      <div className="flex flex-col gap-3">
        <Header back={ORDERS_HREF} title="Order" />
        <Waiting what="the order" error={error} reload={() => reload()} />
      </div>
    );
  }
  const { order, mayDecide } = data;
  const path = `${QR_PATH}/orders/${order.orderId}`;
  const waiting = order.status === 'waiting';

  // A gap in the internet keeps the form and what was typed in it. Only saving waits.
  const asked = waitingChange(order);
  const takesMore =
    order.status === 'accepted' &&
    !order.markedPaid &&
    !['served', 'collected', 'cancelled'].includes(order.stage);
  if (editing && !asked && (waiting || takesMore) && mayDecide && canChange) {
    return (
      <EditOrder
        key={order.status}
        kind={waiting ? 'edit' : 'add'}
        order={order}
        online={online}
        reload={() => reload()}
        onDone={() => {
          setProblems([]);
          setPrices(new Map());
          reload();
          window.location.hash = `${ORDERS_HREF}/${order.orderId}`;
        }}
      />
    );
  }

  const nameOf = (lineId: string) =>
    order.lines.find((line) => line.lineId === lineId)?.name ?? 'An item';
  /** Only new prices: staff can say yes to them. Anything else needs an edit. */
  const onlyPrices = problems.length > 0 && problems.every((p) => p.problem === 'price_changed');

  const last = order.changes.at(-1);
  const post = (to: string, body?: unknown) =>
    callServer(`${path}${to}`, { method: 'POST', ...(body === undefined ? {} : { body }) });
  /** The same dishes at the price of today, for the guests to say yes to. */
  const askPrices = () =>
    run(async () => {
      await post('/changes', {
        id: crypto.randomUUID(),
        kind: 'edit',
        expectedRevision: order.revision,
        reason: 'The price has changed',
        items: liveLines(order).map((l) => ({
          lineId: l.lineId,
          itemId: l.itemId,
          variantId: l.variantId,
          choices: l.chosenChoices.map(({ choiceId, count }) => ({ choiceId, count })),
          amount: l.amount,
          note: l.note,
        })),
      });
      setProblems([]);
      setPrices(new Map());
      toast('Asked the guests');
    });

  const accept = (withPrices: boolean) => {
    const agreed = new Map(prices);
    if (withPrices) for (const p of problems) agreed.set(p.lineId, p);
    setPrices(agreed);
    return run(
      async () => {
        await callServer(`${path}/accept`, {
          method: 'POST',
          body: {
            expectedRevision: order.revision,
            ...(agreed.size > 0
              ? {
                  confirmedAtTable: true,
                  agreed: [...agreed.values()].map((p) => ({
                    lineId: p.lineId,
                    linePaise: p.nowPaise,
                    taxClass: p.nowTaxClass,
                  })),
                }
              : {}),
          },
        });
        toast(`Accepted for ${order.placeName}`);
        window.location.hash = ORDERS_HREF;
      },
      (failure) => {
        const found = problemsOf(failure);
        setProblems(found);
        return found.length > 0;
      },
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={ORDERS_HREF} title={waiting ? 'New QR order' : 'QR order'} />
      <Stale error={error} />
      {order.practice && <PracticeNote>Not a real order, and never counted.</PracticeNote>}
      {editing && !waiting && !takesMore && (
        <Warning>This order is no longer open. Your changes were not saved.</Warning>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-outline-variant bg-surface-bright p-3">
        <span className="text-title">{order.placeName}</span>
        {waiting ? (
          <WaitingChip since={order.sentAt} now={now} />
        ) : (
          <span className="text-label-lg">
            {order.status === 'accepted'
              ? order.storage === 'kept'
                ? stageWords(order)
                : 'Accepted'
              : order.status === 'rejected'
                ? 'Rejected'
                : 'Taken back by the guests'}
          </span>
        )}
      </div>
      {order.disputes.map((d) => (
        <div
          key={d.disputeId}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-error bg-surface-bright p-3"
        >
          <span className="min-w-0 break-words">
            The guests say they did not order <strong>{d.lineName}</strong>
          </span>
          {canFinish && (
            <Button
              look="secondary"
              aria-label={`Sorted: ${d.lineName}`}
              disabled={busy || !online}
              onClick={() =>
                void run(() => post(`/disputes/${d.disputeId}/close`), undefined, d.disputeId)
              }
            >
              Sorted
            </Button>
          )}
        </div>
      ))}
      {asked && (
        <section
          aria-label="Waiting for the guests"
          className="flex flex-col gap-3 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <p className="text-title">Waiting for the guests to say OK</p>
          {asked.reason !== null && <p className="break-words">“{asked.reason}”</p>}
          <div className="text-on-surface">
            <ChangeLines order={order} change={asked} />
          </div>
          <p className="flex justify-between gap-3 text-label-lg">
            <span>Total then</span>
            <span>{rupees(totalAfter(order, asked))}</span>
          </p>
          {mayDecide && canFinish && (
            <div className="grid grid-cols-2 gap-3">
              <Button
                disabled={busy || !online}
                onClick={() =>
                  void run(
                    async () => {
                      await post(`/changes/${asked.changeId}/confirm`);
                      toast('Saved as confirmed at the table');
                    },
                    undefined,
                    'answer',
                  )
                }
              >
                Confirmed at table
              </Button>
              <Button
                look="secondary"
                disabled={busy || !online}
                onClick={() =>
                  void run(() => post(`/changes/${asked.changeId}/withdraw`), undefined, 'answer')
                }
              >
                Take back
              </Button>
            </div>
          )}
        </section>
      )}
      {!asked && last?.status === 'declined' && (waiting || takesMore) && (
        <p
          role="status"
          className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          The guests said no to your change. The order is as they sent it.
        </p>
      )}
      {!asked && last?.status === 'agreed' && waiting && (
        <p
          role="status"
          className="rounded-md border border-primary bg-primary-container p-3 text-on-primary-container"
        >
          The guests said OK to your change.
        </p>
      )}
      {wasConfirmedAtTable(order) && (
        <p className="flex items-center gap-2 text-label-lg">
          <Check aria-hidden className="size-5 shrink-0" />
          Confirmed at table
        </p>
      )}
      {asked && <h3 className="text-label-lg">The order as it is now</h3>}
      <Lines order={order} />
      {order.status === 'rejected' && order.rejectReason !== null && (
        <p>Reason: {order.rejectReason}</p>
      )}
      {order.status === 'accepted' && order.storage === 'orders_dock' && (
        <p className="text-on-surface-variant">It now moves along in Orders.</p>
      )}

      {waiting && problems.length > 0 && (
        <Warning>
          {problems.map((p) => (
            <p key={`${p.lineId} ${p.problem}`}>{problemLine(p, nameOf(p.lineId))}</p>
          ))}
          <p>
            {onlyPrices
              ? 'The guests have to agree first.'
              : canChange
                ? 'Change the order or reject it.'
                : 'You can reject it.'}
          </p>
        </Warning>
      )}

      {waiting && !mayDecide && (
        <p role="status" className="text-on-surface-variant">
          You are not one of those who accept orders here.
        </p>
      )}
      {waiting && mayDecide && canFinish && (
        <div className="flex flex-col gap-3 pt-2">
          {!asked && (problems.length === 0 || onlyPrices) && (
            <Button busy={busy} disabled={!online} onClick={() => void accept(onlyPrices)}>
              {onlyPrices ? 'Confirmed at table, accept' : 'Accept'}
            </Button>
          )}
          {onlyPrices && canChange && (
            <Button look="secondary" disabled={busy || !online} onClick={() => void askPrices()}>
              Ask on their phone
            </Button>
          )}
          <div className="grid grid-cols-2 gap-3">
            {canChange && (
              <Button
                look="secondary"
                disabled={!online || asked !== undefined}
                onClick={() => (window.location.hash = `${ORDERS_HREF}/${order.orderId}/edit`)}
              >
                Change
              </Button>
            )}
            <Button
              look="danger"
              disabled={!online}
              icon={<X aria-hidden className="size-5" />}
              onClick={() => setRejecting(true)}
            >
              Reject
            </Button>
          </div>
          <p className="text-center text-caption text-on-surface-variant">
            The manager is told after 2 minutes.
          </p>
        </div>
      )}

      {takesMore && !asked && mayDecide && canChange && (
        <Button
          look="secondary"
          disabled={!online}
          onClick={() => (window.location.hash = `${ORDERS_HREF}/${order.orderId}/edit`)}
        >
          Add dishes
        </Button>
      )}

      {order.status === 'accepted' && order.storage === 'kept' && canFinish && (
        <Kept order={order} online={online} busy={busy} run={run} me={me} reload={() => reload()} />
      )}

      <Reject
        open={rejecting}
        place={order.placeName}
        busy={busy}
        onClose={() => setRejecting(false)}
        onReject={(reason) =>
          void run(async () => {
            await callServer(`${path}/reject`, { method: 'POST', body: { reason } });
            toast('Order rejected');
            window.location.hash = ORDERS_HREF;
          }).then(() => setRejecting(false))
        }
      />
    </div>
  );
}

function Lines({ order }: { order: Order }) {
  return (
    <dl className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
      {liveLines(order).map((line) => (
        <div key={line.lineId} className="flex justify-between gap-3 p-3">
          <dt className="min-w-0">
            {amountText(line.amount)} {lineTitle(line)}
            {[choiceText(line), line.note ?? ''].map(
              (extra, i) =>
                extra !== '' && (
                  <span key={i} className="block text-caption text-on-surface-variant">
                    {extra}
                  </span>
                ),
            )}
          </dt>
          <dd className="shrink-0">{rupees(line.linePaise)}</dd>
        </div>
      ))}
      {order.note !== null && (
        <div className="flex justify-between gap-3 p-3">
          <dt className="shrink-0 text-on-surface-variant">Note from table</dt>
          <dd className="min-w-0 text-right">{order.note}</dd>
        </div>
      )}
      <div className="flex justify-between gap-3 p-3 text-title">
        <dt>
          Total{' '}
          <span className="text-body text-on-surface-variant">
            {taxWord(liveLines(order).map((l) => l.taxClass))}
          </span>
        </dt>
        <dd>{rupees(order.totalPaise)}</dd>
      </div>
    </dl>
  );
}

function Reject({
  open,
  place,
  busy,
  onClose,
  onReject,
}: {
  open: boolean;
  place: string;
  busy: boolean;
  onClose: () => void;
  onReject: (reason: string) => void;
}) {
  const [chosen, setChosen] = useState<string>(REJECT_REASONS[0].value);
  const [other, setOther] = useState('');
  const reason = chosen || other.trim();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Reject the order of ${place}?`}
      actions={
        <>
          <Button look="secondary" onClick={onClose}>
            Keep it
          </Button>
          <Button
            look="danger"
            busy={busy}
            disabled={reason === ''}
            onClick={() => onReject(reason)}
          >
            Reject order
          </Button>
        </>
      }
    >
      <p>The guests see the reason on their phone.</p>
      <Select label="Reason" value={chosen} options={REJECT_REASONS} onChange={setChosen} />
      {chosen === '' && (
        <Field
          label="Why"
          value={other}
          maxLength={120}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
    </Dialog>
  );
}

/** An order that stays here, because Orders is off: its progress and payment are marked here. */
function Kept({
  order,
  online,
  busy,
  run,
  me,
  reload,
}: {
  order: Order;
  online: boolean;
  busy: boolean;
  run: ReturnType<typeof useAction>['run'];
  me: ReturnType<typeof useMe>;
  reload: () => void;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [why, setWhy] = useState('');
  const path = `${QR_PATH}/orders/${order.orderId}`;
  const next = NEXT[order.stage];
  if (order.stage === 'cancelled') return null;

  const move = (to: Stage, more: object = {}) =>
    callServer(`${path}/stage`, { method: 'PATCH', body: { stage: to, ...more } });
  const stage = (to: Stage, more: object = {}) =>
    run(() => move(to, more), undefined, to === 'cancelled' ? 'cancel' : 'stage');
  // A manager's role may cancel alone. Anyone else needs a manager's PIN.
  const needsPin = !me.manage;

  return (
    <div className="flex flex-col gap-3 pt-2">
      {next && (
        <Button busy={busy} disabled={!online} onClick={() => void stage(next.stage)}>
          Mark {next.label.toLowerCase()}
        </Button>
      )}
      {!order.markedPaid && me.collect && (
        <Button
          look="secondary"
          disabled={!online || busy}
          onClick={() =>
            void run(() => callServer(`${path}/mark-paid`, { method: 'POST' }), undefined, 'paid')
          }
        >
          Mark paid
        </Button>
      )}
      {order.stage !== 'served' && order.stage !== 'collected' && (
        <Button look="quiet" disabled={!online} onClick={() => setCancelling(true)}>
          Cancel order
        </Button>
      )}
      <Dialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        title={`Cancel the order of ${order.placeName}?`}
      >
        <Field label="Why" value={why} maxLength={120} onChange={(e) => setWhy(e.target.value)} />
        {needsPin ? (
          why.trim() === '' ? (
            <p className="text-on-surface-variant">Say why, then a manager enters their PIN.</p>
          ) : (
            <ManagerPin
              action="orders.cancel_accepted"
              recordId={order.orderId}
              amountPaise={order.totalPaise}
              onApproved={async (approvalId) => {
                // What goes wrong is shown on the pad, so it is not caught here.
                try {
                  await move('cancelled', { reason: why.trim(), approvalId });
                  setCancelling(false);
                } finally {
                  reload();
                }
              }}
            />
          )
        ) : (
          <Button
            look="danger"
            busy={busy}
            disabled={why.trim() === ''}
            onClick={() =>
              void stage('cancelled', { reason: why.trim() }).then(() => setCancelling(false))
            }
          >
            Cancel order
          </Button>
        )}
      </Dialog>
    </div>
  );
}
