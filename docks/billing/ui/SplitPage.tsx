import { Button, Stepper, useToast } from '@flicker/ui';
import { useState } from 'react';
import type { Split } from '../offline-bodies';
import {
  CARD,
  FOOT,
  Header,
  Hint,
  OfflineNote,
  Pair,
  Pick,
  Problem,
  problemText,
  useChange,
  useWork,
  Waiting,
} from './common';
import { useBill } from './data';
import { billHref, BILLING_PATH, lineText, rupees } from './model';
import { KIND, partsOf } from './shown';

const MOST_EQUAL = 100;
/** More buttons beside each item than this cannot be told apart. */
const MOST_BY_ITEM = 12;

export function SplitPage({ billId }: { billId: string }) {
  const { bill, error, reload } = useBill(billId);
  const toast = useToast();
  const change = useChange();
  const { run, busy } = useWork();
  const [kind, setKind] = useState<Split['kind']>('equal');
  const [people, setPeople] = useState(2);
  /** Who had each line, by its position. */
  const [had, setHad] = useState<ReadonlyMap<number, ReadonlySet<number>>>(new Map());
  const [problem, setProblem] = useState<string>();
  const back = billHref(billId);
  if (!bill) {
    return (
      <>
        <Header back={back} title="Split" />
        <Waiting error={error} reload={reload} what="the bill" />
      </>
    );
  }

  const byItem = kind === 'items';
  const count = byItem ? Math.min(people, MOST_BY_ITEM) : people;
  const everyone = Array.from({ length: count }, (_, i) => i);
  const split: Split = byItem
    ? {
        kind,
        people: everyone.map((who) => ({
          lines: bill.lines
            .filter((l) => had.get(l.position)?.has(who))
            .map((l) => ({ position: l.position, share: 1 })),
        })),
      }
    : { kind, people: count };
  const parts = bill.payablePaise > 0 ? partsOf(bill, split) : null;
  const tap = (position: number, who: number) => {
    const now = new Set(had.get(position));
    if (!now.delete(who)) now.add(who);
    setHad(new Map(had).set(position, now));
  };
  const fewer = () => {
    setPeople(count - 1);
    setHad(
      new Map([...had].map(([at, all]) => [at, new Set([...all].filter((w) => w < count - 1))])),
    );
  };
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = { split, payablePaise: bill.payablePaise };
        await change(
          { path: `${BILLING_PATH}/bills/${billId}/split`, body, unsent: bill.unsent },
          { kind: KIND.split, body: { billId, ...body } },
        );
        toast('Split saved');
        window.location.hash = back;
      },
      (failure) => {
        setProblem(problemText(failure));
        reload();
      },
    );

  return (
    <>
      <Header back={back} title={`Split ${rupees(bill.payablePaise)}`} />
      <OfflineNote>No internet. The split is saved on this device and sent later.</OfflineNote>
      <Pick
        label="How to split"
        value={kind}
        options={[
          ['equal', 'Equally'],
          ['items', 'By item'],
        ]}
        onChange={setKind}
      />
      <div className={`${CARD} flex items-center justify-between px-4 py-2`}>
        <span className="text-label-lg">People</span>
        <Stepper
          label="people"
          text={String(count)}
          less={count > 2 ? fewer : undefined}
          more={
            count < (byItem ? MOST_BY_ITEM : MOST_EQUAL) ? () => setPeople(count + 1) : undefined
          }
        />
      </div>
      {byItem && (
        <>
          <Hint>Tap who had it. If you tap two, they share it.</Hint>
          <ul aria-label="Who had what" className={CARD}>
            {bill.lines.map((l) => (
              <li
                key={l.position}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <span className="min-w-0 break-words">{lineText(l)}</span>
                <span className="flex flex-wrap gap-1">
                  {everyone.map((who) => {
                    const on = had.get(l.position)?.has(who) ?? false;
                    return (
                      <button
                        key={who}
                        type="button"
                        aria-pressed={on}
                        aria-label={`Person ${who + 1}: ${lineText(l)}`}
                        onClick={() => tap(l.position, who)}
                        className={`size-touch rounded-md border text-label-lg ${
                          on
                            ? 'border-transparent bg-inverse-surface text-inverse-on-surface'
                            : 'border-transparent bg-surface-high'
                        }`}
                      >
                        {who + 1}
                      </button>
                    );
                  })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {parts ? (
        <section aria-label="Who pays what" className={`${CARD} *:px-4 *:py-3`}>
          {parts.map((paise, i) => (
            <Pair key={i} name={`Person ${i + 1}`} value={<strong>{rupees(paise)}</strong>} />
          ))}
        </section>
      ) : (
        byItem && <Hint>Every item needs somebody who had it.</Hint>
      )}
      <div className={`${FOOT} mt-auto`}>
        <Problem text={problem} />
        <Button busy={busy} disabled={!parts} onClick={() => void save()}>
          Save split
        </Button>
      </div>
    </>
  );
}
