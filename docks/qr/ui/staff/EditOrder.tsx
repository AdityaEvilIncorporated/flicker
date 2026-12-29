import { callServer } from '@flicker/dock-sdk/ui';
import { Button, Field, Stepper } from '@flicker/ui';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Header, useAction, Warning } from './common';
import {
  lineTitle,
  liveLines,
  ORDERS_HREF,
  problemLine,
  problemsOf,
  QR_PATH,
  type Amount,
  type Order,
  type Problem,
} from './model';

/** Amounts and removed lines, on one screen. The server prices it again from the menu. */
export function EditOrder({
  order,
  online,
  onDone,
  reload,
}: {
  order: Order;
  online: boolean;
  onDone: () => void;
  reload: () => void;
}) {
  const [lines, setLines] = useState(() => liveLines(order));
  /** The revision the form started from, and whether it had to start again. */
  const [base, setBase] = useState(order.revision);
  const [replaced, setReplaced] = useState(false);
  const [problems, setProblems] = useState<readonly Problem[]>([]);
  const { run, busy } = useAction(reload);
  const back = `${ORDERS_HREF}/${order.orderId}`;

  // Someone else saved first: show theirs, and say so. Our own save also raises the revision.
  if (order.revision !== base && !busy) {
    setBase(order.revision);
    setLines(liveLines(order));
    setProblems([]);
    setReplaced(true);
  }

  const change = (lineId: string, amount: Amount) =>
    setLines((all) => all.map((l) => (l.lineId === lineId ? { ...l, amount } : l)));
  const stepped = (lineId: string, count: number) => ({
    less: count > 1 ? () => change(lineId, { unit: 'piece', count: count - 1 }) : undefined,
    more: count < 999 ? () => change(lineId, { unit: 'piece', count: count + 1 }) : undefined,
  });
  const wrong = lines.some((l) => l.amount.unit === 'gram' && !(l.amount.grams > 0));

  const save = () =>
    run(
      async () => {
        await callServer(`${QR_PATH}/orders/${order.orderId}`, {
          method: 'PATCH',
          body: {
            expectedRevision: base,
            items: lines.map((l) => ({
              lineId: l.lineId,
              itemId: l.itemId,
              variantId: l.variantId,
              choices: l.chosenChoices.map(({ choiceId, count }) => ({ choiceId, count })),
              amount: l.amount,
              note: l.note,
            })),
          },
        });
        onDone();
      },
      (error) => {
        const found = problemsOf(error);
        setProblems(found);
        return found.length > 0;
      },
    );

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header back={back} title={`Edit order, ${order.placeName}`} />
      {replaced && (
        <Warning>This order has changed. It is shown as it is now: make your change again.</Warning>
      )}
      {!online && (
        <p role="status" className="text-on-surface-variant">
          No internet. What you changed stays here; save it when the connection is back.
        </p>
      )}
      {problems.length > 0 && (
        <Warning>
          {problems.map((p) => (
            <p key={`${p.lineId} ${p.problem}`}>
              {problemLine(p, lines.find((l) => l.lineId === p.lineId)?.name ?? 'An item')}
            </p>
          ))}
          <p>Remove it, then save.</p>
        </Warning>
      )}
      <ul className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
        {lines.map((line) => (
          <li key={line.lineId} className="flex items-center gap-2 p-3">
            <span className="min-w-0 grow">{lineTitle(line)}</span>
            {line.amount.unit === 'piece' ? (
              <Stepper
                label={lineTitle(line)}
                text={String(line.amount.count)}
                {...stepped(line.lineId, line.amount.count)}
              />
            ) : (
              <Field
                label={`Grams of ${lineTitle(line)}`}
                type="number"
                inputMode="numeric"
                min={1}
                value={line.amount.grams || ''}
                onChange={(e) =>
                  change(line.lineId, { unit: 'gram', grams: Math.floor(Number(e.target.value)) })
                }
              />
            )}
            <button
              type="button"
              aria-label={`Remove ${lineTitle(line)}`}
              disabled={lines.length === 1}
              onClick={() => setLines((all) => all.filter((l) => l.lineId !== line.lineId))}
              className="grid size-touch shrink-0 place-items-center rounded text-error disabled:opacity-40"
            >
              <Trash2 aria-hidden className="size-5" />
            </button>
          </li>
        ))}
      </ul>
      {lines.length === 1 && (
        <p className="text-caption text-on-surface-variant">
          To remove the last item, reject the order.
        </p>
      )}
      <Button busy={busy} disabled={wrong || !online} onClick={() => void save()}>
        Save changes
      </Button>
      <Button look="secondary" onClick={() => (window.location.hash = back)}>
        Keep as it was
      </Button>
    </div>
  );
}
