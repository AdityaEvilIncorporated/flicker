import { callServer, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, PageHeader, Sheet, useToast } from '@flicker/ui';
import { useState, type ReactNode } from 'react';
import { BACK_REASONS, CANCEL_REASONS } from '../rules';
import {
  Foot,
  Hint,
  LIST,
  NeedsInternet,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  RupeeField,
  SECOND,
  Sum,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import {
  BACK_WORDS,
  BOARD_HREF,
  CANCEL_WORDS,
  DELIVERY_PATH,
  deliveryHref,
  quantityText,
  readRupees,
  reasonWords,
  rupees,
  stageText,
  titleOf,
  whenText,
  type Choices,
  type Line,
  type Whole,
} from './model';

type Asking = 'send' | 'delivered' | 'back' | 'cancel';

export function DeliveryPage({
  id,
  canChange,
  canFinish,
}: {
  id: string;
  canChange: boolean;
  canFinish: boolean;
}) {
  const { data, error, reload } = useServer<Whole>(`${DELIVERY_PATH}/deliveries/${id}`, {
    live: true,
  });
  const { can, canFinish: dockFinishes } = useSignedIn();
  const [asking, setAsking] = useState<Asking>();
  const online = useOnline();
  const toast = useToast();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Delivery" back={BOARD_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { stage, steps } = data;
  const manages = can('deliveries.manage');
  const acts = manages && canFinish;
  const lines = data.lines.filter((one) => !one.isCancelled);
  const allTicked = lines.every((one) => one.isPacked);
  const packing = canFinish && (stage === 'new' || stage === 'packed');
  // The same step may be taken again after it came back, so what was before is part of its id.
  const save = (path: string, body: object, done: string) =>
    run(
      async () => {
        await post(path, recordId({ path, body, after: steps.length }), body);
        toast(done);
        reload();
      },
      (failure) => {
        toast(problemText(failure), { failed: true });
        reload();
      },
    );
  const step = (body: object, done: string) => save(`/deliveries/${id}/steps`, body, done);
  const tick = (line: Line, packed: boolean) =>
    run(async () => {
      await post(`/lines/${line.id}/tick`, crypto.randomUUID(), { packed });
      reload();
    });
  const fromOrders = data.orderId !== null && dockFinishes('orders');
  const canCancel =
    acts &&
    (stage === 'came_back' || ((stage === 'new' || stage === 'packed') && data.orderId === null));

  return (
    <div className={PAGE}>
      <PageHeader title={titleOf(data)} back={BOARD_HREF} />
      <p className="text-on-surface-variant">
        {stageText(data)}, taken {whenText(data.takenAt)}
      </p>

      {manages && (
        <section aria-label="Where it goes" className="panel flex flex-col gap-3 p-4">
          {data.customer ? (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {data.customer.name && (
                  <p className="text-title break-words">{data.customer.name}</p>
                )}
                {data.address && <p className="break-words whitespace-pre-line">{data.address}</p>}
              </div>
              {data.customer.hasPhone && <Call key={data.customer.id} id={data.customer.id} />}
            </div>
          ) : (
            <Hint>{data.app === null ? 'No address yet.' : 'The app has the address.'}</Hint>
          )}
          <dl className="flex flex-col gap-1">
            <Sum name="Order">{rupees(data.totalPaise ?? 0)}</Sum>
            <Sum name="To collect">
              {data.collectPaise === 0 ? 'Nothing' : rupees(data.collectPaise ?? 0)}
            </Sum>
          </dl>
          {data.orderId !== null &&
            data.hasBill === false &&
            data.collectPaise !== 0 &&
            data.collectPaise === data.totalPaise && (
              <Hint>Before any added tax. Once the bill is made, this is what it comes to.</Hint>
            )}
          <div className="flex flex-wrap gap-4">
            {canChange && stage !== 'cancelled' && (
              <a
                href={`${deliveryHref(id)}/change`}
                className="inline-flex min-h-touch items-center text-label-lg text-primary"
              >
                Change details
              </a>
            )}
            {fromOrders && (
              <a
                href={`#/d/orders/open/${id}`}
                className="inline-flex min-h-touch items-center text-label-lg text-primary"
              >
                Open the order
              </a>
            )}
          </div>
        </section>
      )}

      {data.lines.length > 0 && (
        <section aria-label="Items" className="flex flex-col gap-2">
          <h2 className="text-title">Items</h2>
          <ul className={LIST}>
            {data.lines.map((one) => (
              <li key={one.id} className="px-4 py-1">
                {packing && !one.isCancelled ? (
                  <Checkbox
                    label={`${quantityText(one)} ${one.name}`}
                    {...(one.details === null ? {} : { hint: one.details })}
                    checked={one.isPacked}
                    disabled={busy || !online}
                    onChange={(packed) => void tick(one, packed)}
                  />
                ) : (
                  <div
                    className={`min-h-touch py-2 ${one.isCancelled ? 'text-on-surface-variant line-through' : ''}`}
                  >
                    {quantityText(one)} {one.name}
                    {one.details !== null && (
                      <span className="block text-caption text-on-surface-variant">
                        {one.details}
                      </span>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {steps.length > 0 && (
        <section aria-label="History" className="flex flex-col gap-2">
          <h2 className="text-title">What happened</h2>
          <ol className={LIST}>
            {steps.map((one) => (
              <li key={one.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                <span className="min-w-0 grow">
                  <span className="block text-label-lg">{stepText(one)}</span>
                  {one.by !== null && (
                    <span className="block text-caption text-on-surface-variant">by {one.by}</span>
                  )}
                </span>
                <span className="shrink-0 text-on-surface-variant">{whenText(one.at)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {(canCancel || (acts && (stage === 'delivered' || stage === 'came_back'))) && (
        <div className="flex flex-wrap gap-2">
          {(stage === 'delivered' || stage === 'came_back') && (
            <Button
              look="secondary"
              disabled={busy || !online}
              onClick={() => void step({ step: 'reopened' }, 'On its way again')}
            >
              {stage === 'delivered' ? 'It was not delivered' : 'It did not come back'}
            </Button>
          )}
          {canCancel && (
            <Button look="secondary" disabled={!online} onClick={() => setAsking('cancel')}>
              Cancel delivery
            </Button>
          )}
        </div>
      )}

      {canFinish && !['delivered', 'cancelled'].includes(stage) && (stage === 'new' || manages) && (
        <Foot>
          <NeedsInternet />
          {stage === 'new' && (
            <Button
              block
              busy={busy}
              disabled={!online || !allTicked}
              onClick={() => void save(`/deliveries/${id}/packed`, {}, 'Packed')}
            >
              {allTicked ? 'Packed' : 'Tick what is in the packet'}
            </Button>
          )}
          {(stage === 'packed' || stage === 'came_back') && (
            <Button
              block
              busy={busy}
              disabled={!online || !allTicked}
              onClick={() => setAsking('send')}
            >
              {!allTicked
                ? 'Tick what is in the packet'
                : stage === 'packed'
                  ? 'Send out'
                  : 'Send out again'}
            </Button>
          )}
          {stage === 'sent' && (
            <>
              <Button block look="secondary" disabled={!online} onClick={() => setAsking('back')}>
                Came back
              </Button>
              <Button
                block
                busy={busy}
                disabled={!online}
                onClick={() =>
                  data.riderStaffId === null
                    ? void step({ step: 'delivered', cashPaise: 0 }, 'Delivered')
                    : setAsking('delivered')
                }
              >
                Delivered
              </Button>
            </>
          )}
        </Foot>
      )}

      {asking === 'send' && (
        <SendSheet
          hasApp={data.app !== null}
          busy={busy}
          onClose={() => setAsking(undefined)}
          onPick={(riderStaffId, name) => {
            setAsking(undefined);
            void step({ step: 'sent', riderStaffId }, `With ${name}`);
          }}
        />
      )}
      {asking === 'delivered' && (
        <CashSheet
          collectPaise={data.collectPaise ?? 0}
          who={data.rider ?? 'the rider'}
          busy={busy}
          onClose={() => setAsking(undefined)}
          onSave={(cashPaise) => {
            setAsking(undefined);
            void step({ step: 'delivered', cashPaise }, 'Delivered');
          }}
        />
      )}
      {asking === 'back' && (
        <ReasonSheet
          title="Why did it come back?"
          reasons={BACK_REASONS.map((value) => ({ value, label: BACK_WORDS[value] }))}
          action="It came back"
          onClose={() => setAsking(undefined)}
          onSave={(reason) => {
            setAsking(undefined);
            void step({ step: 'came_back', reason }, 'Came back');
          }}
        />
      )}
      {asking === 'cancel' && (
        <ReasonSheet
          title="Cancel this delivery?"
          reasons={CANCEL_REASONS.map((value) => ({ value, label: CANCEL_WORDS[value] }))}
          action="Cancel delivery"
          onClose={() => setAsking(undefined)}
          onSave={(reason) => {
            setAsking(undefined);
            void step({ step: 'cancelled', reason }, 'Cancelled');
          }}
        />
      )}
    </div>
  );
}

function stepText({ step, rider, cashPaise, reason }: Whole['steps'][number]): string {
  switch (step) {
    case 'packed':
      return 'Packed';
    case 'sent':
      return rider === null ? 'Given to the app’s rider' : `Given to ${rider}`;
    case 'delivered':
      return cashPaise ? `Delivered, ${rupees(cashPaise)} in cash` : 'Delivered';
    case 'came_back':
      return `Came back: ${reasonWords(reason ?? '')}`;
    case 'cancelled':
      return `Cancelled: ${reasonWords(reason ?? '')}`;
    case 'reopened':
      return 'That was a mistake, still on its way';
  }
}

/** The number is asked for by itself, and the activity log says who looked. */
function Call({ id }: { id: string }) {
  const [phone, setPhone] = useState<string>();
  const { run, busy } = useWork();
  if (phone !== undefined) {
    return (
      <a href={`tel:${phone}`} className={SECOND}>
        {phone}
      </a>
    );
  }
  return (
    <Button
      look="secondary"
      busy={busy}
      onClick={() =>
        void run(async () => {
          const found = await callServer<{ phone: string | null }>(`/api/customers/${id}/phone`, {
            ...{ method: 'POST', body: {} },
          });
          setPhone(found.phone ?? undefined);
        })
      }
    >
      Show number
    </Button>
  );
}

function SendSheet({
  hasApp,
  busy,
  onPick,
  onClose,
}: {
  hasApp: boolean;
  busy: boolean;
  onPick: (staffId: string | null, name: string) => void;
  onClose: () => void;
}) {
  const { data, error, reload } = useServer<Choices>(`${DELIVERY_PATH}/choices`);
  const row = (key: string, name: string, pick: () => void): ReactNode => (
    <li key={key}>
      <button
        type="button"
        disabled={busy}
        onClick={pick}
        className="flex min-h-14 w-full items-center px-4 py-2 text-left text-label-lg"
      >
        {name}
      </button>
    </li>
  );
  return (
    <Sheet open onClose={onClose} title="Who takes it?">
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <ul aria-label="Riders" className="panel divide-y divide-outline-variant">
          {hasApp && row('app', 'The app’s rider', () => onPick(null, 'the app’s rider'))}
          {data.riders.map(({ id, name }) => row(id, name, () => onPick(id, name)))}
        </ul>
      )}
    </Sheet>
  );
}

/** What was taken at the door. It is the rider's until it is handed in. */
export function CashSheet({
  collectPaise,
  who,
  busy,
  onSave,
  onClose,
}: {
  collectPaise: number;
  /** Undefined when the rider does it. */
  who?: string;
  busy: boolean;
  onSave: (cashPaise: number) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState(() => (collectPaise === 0 ? '0' : String(collectPaise / 100)));
  const cashPaise = readRupees(typed);
  const differs = cashPaise !== undefined && cashPaise !== collectPaise;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Delivered"
      actions={
        <Button
          block
          busy={busy}
          disabled={cashPaise === undefined}
          onClick={() => cashPaise !== undefined && onSave(cashPaise)}
        >
          {cashPaise ? `Delivered, ${rupees(cashPaise)} in cash` : 'Delivered, no cash'}
        </Button>
      }
    >
      <RupeeField
        label={who === undefined ? 'Cash you took' : `Cash that ${who} took`}
        value={typed}
        onChange={setTyped}
        {...(differs ? { hint: `${rupees(collectPaise)} was to be collected` } : {})}
      />
    </Sheet>
  );
}

export function ReasonSheet<V extends string>({
  title,
  reasons,
  action,
  problem,
  onSave,
  onClose,
}: {
  title: string;
  reasons: readonly { readonly value: V; readonly label: string }[];
  action: string;
  problem?: string;
  onSave: (reason: V) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<V>();
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      actions={
        <Button block disabled={!reason} onClick={() => reason && onSave(reason)}>
          {action}
        </Button>
      }
    >
      <Pick label="Reason" value={reason} options={reasons} onChange={setReason} />
      <Problem text={problem} />
    </Sheet>
  );
}
