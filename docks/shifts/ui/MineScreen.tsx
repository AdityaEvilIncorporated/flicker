import { useServer } from '@flicker/dock-sdk/ui';
import { PageHeader } from '@flicker/ui';
import { CARD, Hint, OfflineNote, PAGE, ROW, Waiting } from './common';
import { rupees, SHIFTS_PATH, whenText } from './model';

interface Mine {
  readonly heldPaise: number;
  readonly handovers: readonly {
    readonly id: string;
    readonly at: string;
    readonly countedPaise: number;
    readonly expectedPaise: number;
    readonly staffId: string | null;
  }[];
  readonly people: Readonly<Record<string, string>>;
}

/** For a waiter: the cash they took from guests and have to hand over. */
export default function MineScreen() {
  const { data, error, loadedAt, reload } = useServer<Mine>(`${SHIFTS_PATH}/mine`, {
    ...{ live: true, keep: true },
  });
  return (
    <div className={PAGE}>
      <PageHeader title="Cash on you" />
      <OfflineNote since={loadedAt}>Cash you took since then is not in this.</OfflineNote>
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          <div>
            <p className={data.heldPaise === 0 ? 'text-title' : 'figure text-display'}>
              {data.heldPaise === 0 ? 'Nothing to hand over' : rupees(data.heldPaise)}
            </p>
            {data.heldPaise !== 0 && (
              <Hint>
                From guests who paid you in cash. Bring it to the counter and count it there.
              </Hint>
            )}
          </div>
          {data.handovers.length > 0 && (
            <section aria-labelledby="given" className="flex flex-col gap-2">
              <h2 id="given" className="text-title">
                Handed over
              </h2>
              <ul className={CARD}>
                {data.handovers.map((h) => (
                  <li key={h.id} className={ROW}>
                    <span className="min-w-0 grow">
                      <span className="block">{whenText(h.at)}</span>
                      <span className="block text-caption text-on-surface-variant">
                        to {h.staffId === null ? 'the owner' : (data.people[h.staffId] ?? 'staff')}
                        {h.countedPaise !== h.expectedPaise &&
                          `, ${rupees(h.expectedPaise)} was expected`}
                      </span>
                    </span>
                    <span className="text-label-lg tabular-nums">{rupees(h.countedPaise)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
