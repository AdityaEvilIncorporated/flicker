import { Button, Empty } from '@flicker/ui';
import { useState } from 'react';
import { BOARD, CARDS, ConnectionNote, Header, Waiting } from './common';
import { useOnline } from '@flicker/dock-sdk/ui';
import { useRights, useSave, useTickets } from './data';
import { amount, itemName, KITCHEN_PATH, minutes, ticketName } from './model';

const time = (seconds: number) => `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

/** Finished tickets, the latest first. A wrong tap is undone here. */
export default function Done({ canFinish }: { canFinish: boolean }) {
  const [pages, setPages] = useState(1);
  const { data, error, reload } = useTickets(`${KITCHEN_PATH}/done`, { pages, limit: 30 });
  const rights = useRights();
  const online = useOnline();
  const { save, busy } = useSave(reload);
  if (!data) return <Waiting error={error} reload={() => reload(false)} />;
  const locked = !canFinish || !online || error !== undefined || !rights.cook;

  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <Header back={BOARD} title={`Done today (${data.today?.done ?? 0})`}>
        {data.today?.averageSeconds != null && (
          <p className="text-body-lg text-on-surface-variant">
            Average to ready: {time(data.today.averageSeconds)}
          </p>
        )}
      </Header>
      <ConnectionNote error={error} looking loadedAt={data.loadedAt} />
      {data.tickets.length === 0 ? (
        <Empty title="Nothing finished yet">Served tickets come here.</Empty>
      ) : (
        <ul aria-label="Finished tickets" className={CARDS}>
          {data.tickets.map((ticket) => {
            const served = ticket.items.filter((i) => i.state === 'served');
            const name = ticketName(ticket);
            return (
              <li
                key={ticket.ticketId}
                aria-label={name}
                className="flex flex-col gap-2 rounded-lg border border-outline-variant bg-surface-bright p-3"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-heading">
                    {ticket.label}{' '}
                    {!ticket.practice && <span className="text-body-lg">#{ticket.number}</span>}
                  </h3>
                  <p className="text-body-lg text-on-surface-variant">
                    {minutes(ticket.sentAt, Date.parse(ticket.doneAt ?? ticket.sentAt))} min
                  </p>
                </div>
                <p className="text-body-lg text-on-surface-variant">
                  {ticket.items
                    .map(
                      (i) =>
                        `${amount(i)} ${itemName(i)}${i.state === 'cancelled' ? ' (cancelled)' : ''}`,
                    )
                    .join(', ')}
                </p>
                {!locked && served.length > 0 && (
                  <Button
                    look="secondary"
                    disabled={busy}
                    aria-label={`Put back on the board: ${name}`}
                    onClick={() =>
                      void save('/items/move', {
                        to: 'ready',
                        items: served.map((i) => ({ itemId: i.itemId, from: i.state })),
                      })
                    }
                  >
                    Put back on the board
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data.next !== null && (
        <Button look="secondary" onClick={() => setPages(pages + 1)}>
          Show more
        </Button>
      )}
    </div>
  );
}
