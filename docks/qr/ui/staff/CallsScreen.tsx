import { callServer, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, useToast } from '@flicker/ui';
import { BellRing, Check, Hand } from 'lucide-react';
import { Header, Stale, useAction, useMe, useNow, useOnline, Waiting } from './common';
import { CALL_REASONS, ORDERS_HREF, QR_PATH, waited, type Call, type Calls } from './model';
import { Disputes } from './OrderList';
import { useRing } from './ring';

const URGENT = new Set(['waiters', 'manager']);

export default function CallsScreen({ canFinish }: ScreenProps) {
  const { data, error, reload } = useServer<Calls>(`${QR_PATH}/calls`, { live: true });
  // Names for "on it". A sign-in by email has no device, and then nobody is named.
  const names = useServer<{ staff: { id: string; name: string }[] }>('/api/device');
  const me = useMe();
  const online = useOnline();
  const now = useNow();
  const toast = useToast();
  const { run, busy } = useAction(() => reload());

  const ringing = [
    ...(data?.calls.filter((c) => c.takenByStaffId === null && c.ringsForMe) ?? []).map(
      (c) => c.callId,
    ),
    ...(data?.overdueOrders.filter((o) => o.ringsForMe) ?? []).map((o) => o.orderId),
  ];
  useRing(ringing);

  if (!data) return <Waiting what="the calls" error={error} reload={() => reload()} />;

  const mayAct = canFinish && online && me.answerCalls;
  const open = data.calls.filter((c) => c.takenByStaffId === null);
  const taken = data.calls.filter((c) => c.takenByStaffId !== null);
  const nameOf = (staffId: string | null) =>
    names.data?.staff.find((s) => s.id === staffId)?.name ?? 'someone';

  const post = (call: Call, step: 'take' | 'done') =>
    run(
      async () => {
        await callServer(`${QR_PATH}/calls/${call.callId}/${step}`, { method: 'POST' });
        if (step === 'done') toast(`Done for ${call.placeName}`);
      },
      undefined,
      call.callId,
    );

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header title={open.length === 0 ? 'Table calls' : `Table calls (${open.length})`} />
      <Stale error={error} />
      {data.calls.length === 0 && data.overdueOrders.length === 0 && data.disputes.length === 0 && (
        <Empty title="No calls">When a table asks for someone, it shows here.</Empty>
      )}
      {data.overdueOrders.map((order) => (
        <a
          key={order.orderId}
          href={`${ORDERS_HREF}/${order.orderId}`}
          className="flex min-h-touch flex-col rounded-md border border-error bg-surface-bright p-3"
        >
          <span className="text-title">{order.placeName}</span>
          <span>Order not answered for {waited(order.sentAt, now)}. Open it.</span>
        </a>
      ))}
      <Disputes disputes={data.disputes} />
      <ul aria-label="Calls" className="flex flex-col gap-3">
        {open.map((call) => (
          <li
            key={call.callId}
            className={`flex flex-col gap-2 rounded-md border bg-surface-bright p-3 ${
              URGENT.has(call.alert) ? 'border-error' : 'border-outline-variant'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-title">{call.placeName}</span>
              <span className="inline-flex items-center gap-1 text-label">
                <BellRing aria-hidden className="size-4" />
                {waited(call.openedAt, now)}
              </span>
            </div>
            <p>
              {CALL_REASONS[call.reason]}
              {call.note !== null && `: ${call.note}`}
            </p>
            {mayAct && me.kind === 'staff' && (
              <Button
                aria-label={`I've got it: ${call.placeName}, ${CALL_REASONS[call.reason]}`}
                disabled={busy}
                icon={<Hand aria-hidden className="size-5" />}
                onClick={() => void post(call, 'take')}
              >
                I&apos;ve got it
              </Button>
            )}
            {mayAct && me.kind === 'owner' && (
              <Button look="secondary" disabled={busy} onClick={() => void post(call, 'done')}>
                Mark done
              </Button>
            )}
          </li>
        ))}
        {taken.map((call) => (
          <li
            key={call.callId}
            className="flex flex-wrap items-center gap-3 rounded-md border border-outline-variant bg-surface-bright p-3"
          >
            <span className="min-w-0 grow">
              <span className="block text-label-lg">
                {call.placeName}: {CALL_REASONS[call.reason]}
              </span>
              <span className="block text-caption text-on-surface-variant">
                {nameOf(call.takenByStaffId)} is on it
              </span>
            </span>
            {mayAct && (
              <Button
                look="secondary"
                aria-label={`Done: ${call.placeName}, ${CALL_REASONS[call.reason]}`}
                disabled={busy}
                icon={<Check aria-hidden className="size-5" />}
                onClick={() => void post(call, 'done')}
              >
                Done
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
