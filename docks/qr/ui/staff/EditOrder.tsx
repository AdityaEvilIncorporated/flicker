import { callServer, useServer } from '@flicker/dock-sdk/ui';
import type { ChosenItem, MenuItem } from '@flicker/schemas';
import { Button, Field, Sheet, Stepper, useToast } from '@flicker/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { priceText } from '../diner/data';
import { ItemSheet } from '../diner/ItemSheet';
import { Header, Rows, useAction, Waiting, Warning } from './common';
import {
  lineTitle,
  liveLines,
  ORDERS_HREF,
  problemLine,
  problemsOf,
  QR_PATH,
  SCAN_PATH,
  type Amount,
  type Line,
  type Order,
  type Problem,
  type ScanData,
} from './model';

/** A dish picked here, as the server takes it, with a name to show. */
const picked = (item: MenuItem, chosen: ChosenItem): Line => ({
  lineId: chosen.lineId,
  itemId: chosen.itemId,
  variantId: chosen.variantId,
  name: item.name,
  variantName: item.variants.find((v) => v.variantId === chosen.variantId)?.name ?? null,
  chosenChoices: chosen.choices,
  choices: chosen.choices.map(({ choiceId, count }) => ({
    count,
    name: item.groups.flatMap((g) => g.choices).find((c) => c.choiceId === choiceId)?.name ?? '',
  })),
  amount: chosen.amount,
  linePaise: 0,
  taxClass: item.taxClass,
  note: chosen.note,
  cancelled: null,
});

/**
 * Amounts, removed and added dishes, on one screen. Nothing changes on the order until the guests
 * say yes: on their phone, or to the waiter at the table. An accepted order only takes more dishes;
 * taking one off is done where the order is kept.
 */
export function EditOrder({
  kind,
  order,
  online,
  onDone,
  reload,
}: {
  kind: 'edit' | 'add';
  order: Order;
  online: boolean;
  onDone: () => void;
  reload: () => void;
}) {
  const start = () => (kind === 'edit' ? liveLines(order) : []);
  const [lines, setLines] = useState(start);
  const [reason, setReason] = useState('');
  const [adding, setAdding] = useState(false);
  /** The same id when the same thing is sent again, so a lost answer asks nothing twice. */
  const attempt = useRef<{ sent: string; id: string }>(undefined);
  /** The revision the form started from, and whether it had to start again. */
  const [base, setBase] = useState(order.revision);
  const [replaced, setReplaced] = useState(false);
  const [problems, setProblems] = useState<readonly Problem[]>([]);
  const toast = useToast();
  const { run, busy } = useAction(reload);
  const back = `${ORDERS_HREF}/${order.orderId}`;

  // Someone else saved first: show theirs, and say so. Our own save also raises the revision.
  if (order.revision !== base && !busy) {
    setBase(order.revision);
    setLines(start());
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

  const save = (confirmedAtTable: boolean) =>
    run(
      async () => {
        const what = {
          kind,
          expectedRevision: base,
          confirmedAtTable,
          reason: reason.trim() || null,
          items: lines.map((l) => ({
            lineId: l.lineId,
            itemId: l.itemId,
            variantId: l.variantId,
            choices: l.chosenChoices.map(({ choiceId, count }) => ({ choiceId, count })),
            amount: l.amount,
            note: l.note,
          })),
        };
        const sent = JSON.stringify(what);
        if (attempt.current?.sent !== sent) attempt.current = { sent, id: crypto.randomUUID() };
        await callServer(`${QR_PATH}/orders/${order.orderId}/changes`, {
          method: 'POST',
          body: { id: attempt.current.id, ...what },
        });
        toast(confirmedAtTable ? 'Saved as confirmed at the table' : 'Asked the guests');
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
      <Header
        back={back}
        title={`${kind === 'edit' ? 'Change order' : 'Add dishes'}, ${order.placeName}`}
      />
      {replaced && (
        <Warning>This order has changed. It is shown as it is now: make your change again.</Warning>
      )}
      {!online && (
        <p role="status" className="text-on-surface-variant">
          No internet. What you changed stays here until the connection is back.
        </p>
      )}
      {problems.length > 0 && (
        <Warning>
          {problems.map((p) => (
            <p key={`${p.lineId} ${p.problem}`}>
              {problemLine(p, lines.find((l) => l.lineId === p.lineId)?.name ?? 'An item')}
            </p>
          ))}
          <p>Take it off, then ask again.</p>
        </Warning>
      )}
      {lines.length > 0 && (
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
                disabled={kind === 'edit' && lines.length === 1}
                onClick={() => setLines((all) => all.filter((l) => l.lineId !== line.lineId))}
                className="grid size-touch shrink-0 place-items-center rounded text-error disabled:opacity-40"
              >
                <Trash2 aria-hidden className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button
        look="secondary"
        disabled={!online}
        icon={<Plus aria-hidden className="size-5" />}
        onClick={() => setAdding(true)}
      >
        Add a dish
      </Button>
      {kind === 'edit' && lines.length === 1 && (
        <p className="text-caption text-on-surface-variant">
          To remove the last item, reject the order.
        </p>
      )}
      <Field
        label="Reason, shown to the guests"
        value={reason}
        maxLength={120}
        placeholder="Ghee roast is sold out"
        onChange={(e) => setReason(e.target.value)}
      />
      <Button
        busy={busy}
        disabled={wrong || !online || lines.length === 0}
        onClick={() => void save(false)}
      >
        Ask on their phone
      </Button>
      <Button
        look="secondary"
        disabled={wrong || !online || busy || lines.length === 0}
        onClick={() => void save(true)}
      >
        Confirmed at table
      </Button>
      <p className="text-caption text-on-surface-variant">
        Use “Confirmed at table” only when the guests have said yes to you. It is kept with your
        name.
      </p>
      {adding && (
        <AddDish
          onClose={() => setAdding(false)}
          add={(line) => {
            setLines((all) => [...all, line]);
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

function AddDish({ add, onClose }: { add: (line: Line) => void; onClose: () => void }) {
  const { data, error, reload } = useServer<ScanData>(SCAN_PATH, { keep: true });
  const [wanted, setWanted] = useState('');
  const [open, setOpen] = useState<MenuItem>();
  if (open) {
    return (
      <ItemSheet
        item={open}
        canAdd
        addWord="Put on the list"
        onClose={() => setOpen(undefined)}
        add={async (chosen) => {
          add(picked(open, chosen));
          return undefined;
        }}
      />
    );
  }
  const items = (data?.categories ?? [])
    .flatMap((c) => c.items)
    .filter((i) => !i.soldOut && i.name.toLowerCase().includes(wanted.trim().toLowerCase()));
  return (
    <Sheet open onClose={onClose} title="Add a dish">
      {data ? (
        <>
          <Field label="Find a dish" value={wanted} onChange={(e) => setWanted(e.target.value)} />
          {items.length === 0 && <p>No such dish on the menu now.</p>}
          <Rows label="Dishes">
            {items.slice(0, 50).map((item) => (
              <li key={item.itemId}>
                <button
                  type="button"
                  onClick={() => setOpen(item)}
                  className="flex min-h-touch w-full items-center justify-between gap-3 px-3 py-2 text-left"
                >
                  <span className="min-w-0 break-words">{item.name}</span>
                  <span className="shrink-0">{priceText(item)}</span>
                </button>
              </li>
            ))}
          </Rows>
        </>
      ) : (
        <Waiting what="the menu" error={error} reload={() => reload()} />
      )}
    </Sheet>
  );
}
