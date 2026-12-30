import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Chip, cx, Empty } from '@flicker/ui';
import { BIG, BOARD, CARDS, ConnectionNote, Header, Waiting } from './common';
import { useCanSave, useSave, useUntold } from './data';
import { amount, itemName, minutes, type Ticket } from './model';

/** After this long, an order nobody has said aloud stands out. */
const SLOW_MINUTES = 3;

const HEADING: Record<Ticket['mark'], string | undefined> = {
  new: undefined,
  added: 'Added',
  cancelled: 'Cancelled',
  held: 'Hold',
  released: 'Start now',
};

const SLIP_PROBLEM = {
  names: 'The printer cannot write this name. Tell the kitchen.',
  no_slip: 'No slip could be made. Tell the kitchen.',
};

/** One message can go to several stations. It is said once. */
function messages(tickets: readonly Ticket[]) {
  const found = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const key = `${t.batchId} ${t.orderId} ${t.mark}`;
    found.set(key, [...(found.get(key) ?? []), t]);
  }
  return [...found.entries()];
}

/** What a waiter still has to say aloud in the kitchen. */
export default function TellScreen({ canChange }: ScreenProps) {
  const { data, error, reload, now, waiting } = useUntold();
  const can = useCanSave(error);
  const { save, busy } = useSave(reload);
  if (!data) return <Waiting error={error} reload={() => reload(false)} />;
  const locked = !canChange || !can.taps;

  const tell = (tickets: readonly Ticket[]) => {
    const [first] = tickets as [Ticket];
    const local = tickets.some((t) => t.local);
    const ticketIds = tickets.map((t) => t.ticketId);
    // What the server does not have yet is named by its lines.
    const lineIds = local ? [...new Set(tickets.flatMap((t) => t.items.map((i) => i.lineId)))] : [];
    const { orderId, label } = first;
    const body = { orderId, label, ticketIds: local ? [] : ticketIds, lineIds };
    void save(
      '/tickets/told',
      { ticketIds },
      { here: { kind: 'kitchen.order.told', body }, first: local || waiting },
    );
  };

  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <Header back={BOARD} title="Tell the kitchen" />
      <ConnectionNote error={error} loadedAt={data.loadedAt} />
      {data.tickets.length === 0 ? (
        <Empty title="The kitchen knows everything">
          Orders for stations that are told by voice appear here.
        </Empty>
      ) : (
        <ul aria-label="Not told yet" className={CARDS}>
          {messages(data.tickets).map(([key, tickets]) => {
            const [first] = tickets as [Ticket];
            const age = minutes(first.sentAt, now);
            const problems = tickets.map((t) => t.slipProblem);
            const problem = problems.includes('no_slip') ? 'no_slip' : problems.find(Boolean);
            return (
              <li
                key={key}
                aria-label={first.label}
                className={cx(
                  'flex flex-col gap-2 rounded-lg border-2 bg-surface-bright p-3',
                  age >= SLOW_MINUTES ? 'border-secondary' : 'border-outline-variant',
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-heading">{first.label}</h3>
                  <p
                    className={cx(
                      'text-body-lg',
                      age >= SLOW_MINUTES ? 'text-secondary' : 'text-on-surface-variant',
                    )}
                  >
                    {age} min ago
                  </p>
                </div>
                {problem && <p className="text-body-lg text-secondary">{SLIP_PROBLEM[problem]}</p>}
                {HEADING[first.mark] && (
                  <p>
                    <Chip
                      status={first.mark === 'cancelled' ? 'overdue' : 'newOrder'}
                      label={HEADING[first.mark] as string}
                    />
                  </p>
                )}
                {tickets.map((t) => (
                  <div key={t.ticketId}>
                    <p className="text-label text-on-surface-variant">{t.stationName}</p>
                    <ul>
                      {t.items.map((i) => (
                        <li key={i.itemId} className="text-title">
                          <span className={cx(i.state === 'cancelled' && 'line-through')}>
                            {amount(i)} {itemName(i)}
                            {i.choices.length > 0 && `, ${i.choices.map((c) => c.name).join(', ')}`}
                          </span>
                          {i.state === 'cancelled' && first.mark !== 'cancelled' && (
                            <span className="block text-error">Cancelled. Do not make it.</span>
                          )}
                          {i.held && (
                            <span className="block text-error">
                              Hold, course {i.course}. Do not cook yet.
                            </span>
                          )}
                          {i.note && <span className="block text-secondary">Note: {i.note}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {first.note && <p className="text-title text-secondary">Note: {first.note}</p>}
                <Button
                  className={BIG}
                  disabled={locked || busy}
                  aria-label={`Told kitchen: ${first.label}`}
                  onClick={() => tell(tickets)}
                >
                  Told kitchen
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
