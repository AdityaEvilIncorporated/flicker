import { callServer, useOnline } from '@flicker/dock-sdk/ui';
import { dayInWords, Hint, Problem, useWork } from '@flicker/dock-sdk/counter';
import { Button, Sheet, useToast } from '@flicker/ui';
import { useState } from 'react';
import { KIND_NAMES, PATH, ROW, type WinView } from './model';
import { REASONS } from './reasons';

const indiaDay = (at: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(at));

export function stateText({ state, lastDay, givenAt }: WinView): string {
  if (state === 'given') {
    return givenAt === null ? 'Handed over' : `Handed over ${dayInWords(indiaDay(givenAt))}`;
  }
  if (state === 'gone') return 'Taken back, the bill was changed';
  if (state === 'ended') return `Not collected by ${dayInWords(lastDay)}`;
  return `Until ${dayInWords(lastDay)}`;
}

/** Asks once more: a prize that was handed over cannot be taken back here. */
export function GiveSheet({
  prize,
  onClose,
  onDone,
}: {
  prize: WinView;
  onClose: () => void;
  onDone: () => void;
}) {
  const { run, busy } = useWork(REASONS);
  const toast = useToast();
  const [id] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  return (
    <Sheet open onClose={onClose} title={prize.name}>
      <p>Give it to the guest first. After this the prize is used up.</p>
      <Problem text={problem} />
      <Button
        busy={busy}
        onClick={() =>
          void run(async () => {
            setProblem(undefined);
            await callServer(`${PATH}/wins/${prize.winId}/give`, { method: 'POST', body: { id } });
            toast('Prize handed over');
            onDone();
          }, setProblem)
        }
      >
        The guest has it
      </Button>
    </Sheet>
  );
}

export function PrizeRow({
  prize,
  canGive,
  onGive,
}: {
  prize: WinView;
  canGive: boolean;
  onGive: () => void;
}) {
  const online = useOnline();
  return (
    <li className={ROW}>
      <span className="flex min-w-0 grow flex-col">
        <span className="break-words text-label-lg">{prize.name}</span>
        <span className="text-on-surface-variant">
          {KIND_NAMES[prize.kind]}. {stateText(prize)}
        </span>
      </span>
      {prize.state === 'open' && canGive && (
        <Button
          className="shrink-0"
          disabled={!online}
          aria-label={`Hand over: ${prize.name}`}
          onClick={onGive}
        >
          Hand over
        </Button>
      )}
    </li>
  );
}

/** What a scanned card won. */
export function CardPrize({
  prize,
  canGive,
  onDone,
}: {
  prize: WinView | null;
  canGive: boolean;
  onDone: () => void;
}) {
  const online = useOnline();
  const [giving, setGiving] = useState(false);
  if (prize === null) {
    return (
      <section className="panel flex flex-col gap-1 p-4">
        <p className="figure text-headline">No prize</p>
        <Hint>This card won nothing.</Hint>
      </section>
    );
  }
  return (
    <section aria-label="Prize" className="panel flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <p className="figure break-words text-headline">{prize.name}</p>
        <p className="text-on-surface-variant">{stateText(prize)}</p>
      </div>
      {prize.state === 'open' && canGive && (
        <Button disabled={!online} onClick={() => setGiving(true)}>
          Hand over
        </Button>
      )}
      {giving && (
        <GiveSheet
          prize={prize}
          onClose={() => setGiving(false)}
          onDone={() => {
            setGiving(false);
            onDone();
          }}
        />
      )}
    </section>
  );
}
