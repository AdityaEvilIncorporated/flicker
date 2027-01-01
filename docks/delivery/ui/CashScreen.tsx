import { useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import {
  Group,
  Hint,
  Line,
  NeedsInternet,
  PAGE,
  post,
  Problem,
  problemText,
  ROW,
  RupeeField,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import { BOARD_HREF, DELIVERY_PATH, readRupees, rupees, whenText } from './model';

interface Holder {
  readonly staffId: string;
  readonly name: string;
  readonly heldPaise: number;
  readonly runs: number;
}
interface Cash {
  readonly holders: readonly Holder[];
  readonly handovers: readonly {
    readonly id: string;
    readonly name: string;
    readonly expectedPaise: number;
    readonly countedPaise: number;
    readonly reason: string | null;
    readonly by: string | null;
    readonly at: string;
  }[];
}

/** What riders took at the door and still have on them. */
export default function CashScreen({ canFinish }: ScreenProps) {
  const { data, error, reload } = useServer<Cash>(`${DELIVERY_PATH}/cash`, { live: true });
  const { isOn } = useSignedIn();
  const [open, setOpen] = useState<Holder>();
  return (
    <div className={PAGE}>
      <PageHeader title="Riders’ cash" back={BOARD_HREF} />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          {data.holders.length === 0 ? (
            <Empty title="No rider has cash">What they take at the door shows here.</Empty>
          ) : (
            <Group title="With riders">
              {data.holders.map((one) => (
                <li key={one.staffId}>
                  <button
                    type="button"
                    disabled={!canFinish}
                    onClick={() => setOpen(one)}
                    className={ROW}
                  >
                    <span className="min-w-0 grow">
                      <span className="block text-label-lg break-words">{one.name}</span>
                      <span className="block text-caption text-on-surface-variant">
                        {one.runs === 1 ? '1 delivery' : `${one.runs} deliveries`}
                      </span>
                    </span>
                    <span className="figure text-[1.5rem]">{rupees(one.heldPaise)}</span>
                  </button>
                </li>
              ))}
            </Group>
          )}
          {data.holders.length > 0 && isOn('payments') && (
            <Hint>
              Once you have it, take the payment on each bill, so that it counts in your drawer.
            </Hint>
          )}
          <Group title="Handed in" count={data.handovers.length}>
            {data.handovers.map((one) => (
              <Line
                key={one.id}
                name={one.name}
                under={[
                  `${whenText(one.at)}${one.by === null ? '' : `, to ${one.by}`}`,
                  ...(one.countedPaise === one.expectedPaise
                    ? []
                    : [`${rupees(one.expectedPaise)} was expected: ${one.reason ?? ''}`]),
                ].join('. ')}
                end={rupees(one.countedPaise)}
              />
            ))}
          </Group>
        </>
      )}
      {open && (
        <HandIn
          holder={open}
          onClose={() => setOpen(undefined)}
          onDone={() => {
            setOpen(undefined);
            reload();
          }}
          onChanged={() => reload()}
        />
      )}
    </div>
  );
}

function HandIn({
  holder,
  onClose,
  onDone,
  onChanged,
}: {
  holder: Holder;
  onClose: () => void;
  onDone: () => void;
  onChanged: () => void;
}) {
  const { staffId, name, heldPaise } = holder;
  const [typed, setTyped] = useState('');
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const toast = useToast();
  const { run, busy } = useWork();
  const countedPaise = readRupees(typed);
  const differs = countedPaise !== undefined && countedPaise !== heldPaise;
  const ok = countedPaise !== undefined && (!differs || why.trim() !== '');
  const save = () =>
    run(
      async () => {
        if (countedPaise === undefined) return;
        setProblem(undefined);
        const reason = differs ? why.trim() : null;
        const body = { staffId, heldPaise, countedPaise, reason };
        await post('/handovers', recordId(body), body);
        toast(`${rupees(countedPaise)} from ${name}`);
        onDone();
      },
      (error) => {
        setProblem(problemText(error));
        onChanged();
      },
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${name} has ${rupees(heldPaise)}`}
      actions={
        <Button block busy={busy} disabled={!ok} onClick={() => void save()}>
          {countedPaise === undefined ? 'Count it first' : `Take ${rupees(countedPaise)}`}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <RupeeField label="Cash you counted" value={typed} onChange={setTyped} />
        {differs && (
          <Field
            label={`Why is it ${rupees(Math.abs(countedPaise - heldPaise))} ${
              countedPaise < heldPaise ? 'less' : 'more'
            }?`}
            autoComplete="off"
            maxLength={120}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
          />
        )}
        <NeedsInternet />
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}
