import { ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, cx } from '@flicker/ui';
import { BIG, BOARD, CARDS, ConnectionNote, Header, LINK, Waiting } from './common';
import { useOnline, useRights, useSave } from './data';
import { amount, itemName, KITCHEN_PATH, type Item, type Ticket } from './model';

const WORD: Record<Item['state'], string> = {
  new: 'Waiting',
  preparing: 'Cooking',
  ready: 'Ready',
  served: 'Served',
  cancelled: 'Cancelled',
};

/** One order by course, to keep a course back or let the kitchen start it. */
export default function OrderCourses({
  canChange,
  canFinish,
  orderId,
}: {
  canChange: boolean;
  canFinish: boolean;
  orderId: string;
}) {
  const { data, error, reload } = useServer<{ tickets: Ticket[] }>(
    `${KITCHEN_PATH}/orders/${orderId}`,
    { live: true },
  );
  const rights = useRights();
  const online = useOnline();
  const { save, busy } = useSave(() => reload({ background: true }));
  if (!data) return <Waiting error={error as ServerError | undefined} reload={() => reload()} />;
  const locked = !canFinish || !online || error !== undefined || !rights.known;

  // A change is its own ticket, so an item is on several of them.
  const items = [
    ...new Map(data.tickets.flatMap((t) => t.items).map((i) => [i.itemId, i])).values(),
  ];
  const first = data.tickets[0] as Ticket;
  const courses = [...new Set(items.map((i) => i.course))].sort((a, b) => (a ?? 0) - (b ?? 0));

  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <Header back={BOARD} title={first.label}>
        {first.typedHere && rights.known && canChange && (
          <a href={`${BOARD}/new/${orderId}`} className={LINK}>
            Add items
          </a>
        )}
      </Header>
      <ConnectionNote error={error} />
      <ul className={CARDS}>
        {courses.map((course) => {
          const here = items.filter((i) => i.course === course);
          const wanted = here.filter((i) => i.state !== 'cancelled');
          const held = wanted.some((i) => i.held);
          const startable = wanted.length > 0 && wanted.every((i) => i.state === 'new');
          const title = course === null ? 'No course' : `Course ${course}`;
          return (
            <li
              key={course ?? 0}
              aria-label={title}
              className={cx(
                'flex flex-col gap-2 rounded-lg border-2 p-3',
                held ? 'border-outline bg-surface-low' : 'border-outline-variant bg-surface-bright',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-heading">{title}</h3>
                {held && <Chip status="queued" label="On hold" />}
              </div>
              <ul className="divide-y divide-outline-variant">
                {here.map((i) => (
                  <li key={i.itemId} className="flex min-h-14 items-center gap-3 py-2">
                    <span
                      className={cx('grow text-title', i.state === 'cancelled' && 'line-through')}
                    >
                      {amount(i)} {itemName(i)}
                    </span>
                    <span className="text-label-lg text-on-surface-variant">
                      {i.held ? 'Held' : WORD[i.state]}
                    </span>
                  </li>
                ))}
              </ul>
              {!locked && course !== null && (held || startable) && (
                <Button
                  look={held ? 'primary' : 'secondary'}
                  className={BIG}
                  disabled={busy}
                  onClick={() =>
                    void save(`/orders/${orderId}/${held ? 'release' : 'hold'}`, { course })
                  }
                >
                  {held ? `Start course ${course}` : `Hold course ${course}`}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
