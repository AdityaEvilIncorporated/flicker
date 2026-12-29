import { FEATURES } from '@flicker/schemas';
import { Button, Checkbox, Dialog, Field, Select } from '@flicker/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useLoad, wordsFor } from '../api';
import { Panel } from '../parts';
import {
  checkChoices,
  choose,
  isChanged,
  mayAdd,
  startChoices,
  type Choice,
  type SentLine,
} from '../plan';
import type { Kind, Line, ListPrice, Me } from '../types';
import { count, day, featureName, rupees } from '../words';

const KINDS: { value: Kind; label: string }[] = [
  { value: 'paid', label: 'Paid' },
  { value: 'trial', label: 'Trial' },
  { value: 'free', label: 'Free' },
];

export type PlanEditorProps = {
  me: Me;
  restaurant: string;
  lines: Line[];
  list: ListPrice[];
  stopped?: string[];
  /** What the owner asked for at signup. */
  asked?: string[];
  /** On the button. The same words head the last check before saving. */
  action: string;
  busy: boolean;
  /** Of a restaurant that is open already, so its unfinished work can be shown. */
  restaurantId?: string;
  /** Resolves to true once it is saved. `openSeen` is the unfinished work that was on screen. */
  onSave: (lines: SentLine[], openSeen: Record<string, number>) => Promise<boolean>;
};

/** The restaurant's own price sheet: each feature Paid, Trial or Free, with its price. */
export function PlanEditor(props: PlanEditorProps) {
  const { me, restaurant, lines, list, stopped = [], asked = [], action, busy, onSave } = props;
  const known = { lines, list, asked };
  const [choices, setChoices] = useState(() => startChoices(me, known));
  const [asking, setAsking] = useState(false);
  const [openSeen, setOpenSeen] = useState<Record<string, number>>();
  const [looks, setLooks] = useState(0);

  const checked = checkChoices(me, choices, known);
  const boss = me.level === 'superadmin';
  const mayPrice = boss || me.mayChangePrices;
  const mayRemove = mayPrice;
  const removed = lines.filter((l) => !choices[l.dockId]?.chosen).map((l) => l.dockId);
  const mustLook = props.restaurantId !== undefined && removed.length > 0;
  const ask = () => {
    setOpenSeen(undefined);
    setAsking(true);
  };
  const before = lines.filter((l) => l.kind === 'paid').reduce((sum, l) => sum + l.pricePaise, 0);
  const canSave =
    checked.lines.length > 0 || lines.length > 0
      ? Object.keys(checked.errors).length === 0 && isChanged(lines, checked.lines)
      : false;
  const shown = FEATURES.filter(
    ({ dockId }) =>
      lines.some((l) => l.dockId === dockId) ||
      asked.includes(dockId) ||
      mayAdd(
        me,
        list.find((l) => l.dockId === dockId),
      ),
  );

  const row = (dockId: string, name: string, needs: readonly string[] | undefined): ReactNode => {
    const choice = choices[dockId];
    if (choice === undefined) return null;
    const line = lines.find((l) => l.dockId === dockId);
    const listed = list.find((l) => l.dockId === dockId);
    const set = (change: Partial<Choice>) =>
      setChoices((all) => ({ ...all, [dockId]: { ...choice, ...change } }));
    const ready = mayAdd(me, listed);
    const mayTry = boss || (me.trialDaysMax > 0 && line?.trialEndsAt == null);
    // What was agreed changes only with the right to change prices.
    const kinds = KINDS.filter(
      ({ value }) =>
        value === choice.kind ||
        ((line === undefined || mayPrice) &&
          (value === 'paid' || (value === 'trial' && mayTry) || (value === 'free' && boss))),
    );
    const hints = [
      listed !== undefined ? `List price ${rupees(listed.pricePaise)}` : 'No list price',
      ...(asked.includes(dockId) ? ['Asked for'] : []),
      ...(line === undefined && !ready ? ['Not released yet'] : []),
      ...(listed?.release === 'beta' ? ['Beta'] : []),
      ...(needs ? ['Needs Menu'] : []),
      ...(line?.trialEndsAt != null
        ? [
            new Date(line.trialEndsAt) > new Date()
              ? `Trial until ${day(line.trialEndsAt)}`
              : `Trial ended ${day(line.trialEndsAt)}, now read-only`,
          ]
        : []),
      ...(line !== undefined && !line.on ? ['Switched off by the restaurant'] : []),
      ...(stopped.includes(dockId) ? ['Stopped for everyone'] : []),
    ];
    return (
      <li key={dockId} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:gap-4">
        <Checkbox
          className="grow"
          label={name}
          hint={hints.join(' · ')}
          checked={choice.chosen}
          disabled={line !== undefined ? !mayRemove : !ready}
          onChange={(chosen) => setChoices((all) => choose(all, dockId, chosen))}
        />
        {choice.chosen && (
          <div className="flex flex-wrap items-end gap-2 pl-9 sm:flex-nowrap sm:pl-0">
            <Select
              label={`${name}: how it is given`}
              hideLabel
              className="w-28"
              value={choice.kind}
              options={kinds}
              onChange={(kind) => set({ kind })}
            />
            {choice.kind === 'trial' && (
              <Field
                label="Days"
                className="w-20"
                inputMode="numeric"
                aria-label={`${name}: days of trial`}
                placeholder={line?.kind === 'trial' ? 'Keep' : ''}
                value={choice.days}
                onChange={(e) => set({ days: e.target.value.trim() })}
              />
            )}
            {choice.kind !== 'free' && (
              <Field
                label={choice.kind === 'trial' ? 'Then a month' : 'A month'}
                className="w-32"
                prefix="₹"
                inputMode="decimal"
                aria-label={`${name}: price a month`}
                readOnly={!mayPrice}
                value={choice.price}
                onChange={(e) => set({ price: e.target.value })}
              />
            )}
          </div>
        )}
        {checked.errors[dockId] && (
          <p role="alert" className="pl-9 text-label sm:w-32 sm:shrink-0 sm:self-center sm:pl-0">
            {checked.errors[dockId]}
          </p>
        )}
      </li>
    );
  };

  const total = (
    <dl className="flex flex-col gap-1">
      {lines.length > 0 && (
        <div className="flex justify-between gap-4 text-on-surface-variant">
          <dt>Now</dt>
          <dd>{rupees(before)} a month</dd>
        </div>
      )}
      <div className="flex justify-between gap-4 text-title">
        <dt>{lines.length > 0 ? 'New total' : 'Total'}</dt>
        <dd>{rupees(checked.nowPaise)} a month</dd>
      </div>
      {checked.afterTrialsPaise !== checked.nowPaise && (
        <div className="flex justify-between gap-4 text-on-surface-variant">
          <dt>After trials</dt>
          <dd>{rupees(checked.afterTrialsPaise)} a month</dd>
        </div>
      )}
    </dl>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_18rem]">
      <Panel title="Features and prices">
        {shown.length === 0 ? (
          <p>No feature is released yet. Set prices and releases in the price list first.</p>
        ) : (
          <ul className="divide-y divide-outline-variant">
            {shown.map((f) => row(f.dockId, f.name, f.needs))}
          </ul>
        )}
      </Panel>
      <Panel title="What the owner sees">
        <p className="wrap-anywhere">{restaurant} Bundle</p>
        <p className="mb-3 text-caption text-on-surface-variant">
          The features and the total, never the single prices.
        </p>
        {total}
        <Button className="mt-4" block disabled={!canSave} onClick={ask}>
          {action}
        </Button>
      </Panel>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={action}
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              busy={busy}
              disabled={mustLook && openSeen === undefined}
              onClick={() =>
                void onSave(checked.lines, openSeen ?? {}).then((ok) => {
                  if (ok) return setAsking(false);
                  // Something may have opened since: look again before the next try.
                  setOpenSeen(undefined);
                  setLooks((n) => n + 1);
                })
              }
            >
              {action}
            </Button>
          </>
        }
      >
        <p>
          {removed.length > 0
            ? 'Removed features become read-only at once. Past records can still be seen.'
            : 'This applies at once.'}
        </p>
        {asking && mustLook && (
          <OpenWork
            key={looks}
            restaurantId={props.restaurantId ?? ''}
            docks={removed}
            onRead={setOpenSeen}
          />
        )}
        {total}
      </Dialog>
    </div>
  );
}

/** What is unfinished in the features being removed. Without it they cannot be removed. */
function OpenWork(props: {
  restaurantId: string;
  docks: string[];
  onRead: (seen: Record<string, number>) => void;
}) {
  const { restaurantId, docks, onRead } = props;
  const query = docks.map((d) => `dock=${encodeURIComponent(d)}`).join('&');
  const page = useLoad<{ docks: { dockId: string; open: number | null }[] }>(
    `restaurants/${restaurantId}/open-work?${query}`,
  );
  const found = page.data?.docks;
  const unread = found?.some((f) => f.open === null) ?? false;
  useEffect(() => {
    if (found && !unread) onRead(Object.fromEntries(found.map((f) => [f.dockId, f.open ?? 0])));
  }, [found, unread, onRead]);

  if (page.error !== undefined || unread) {
    return (
      <div role="alert">
        <p>
          {page.error !== undefined
            ? wordsFor(page.error)
            : 'The unfinished work could not be read, so nothing can be removed now.'}
        </p>
        <Button look="secondary" onClick={page.reload}>
          Try again
        </Button>
      </div>
    );
  }
  if (!found) return <p>Looking for unfinished work…</p>;
  return (
    <ul aria-label="Unfinished work">
      {found.map((f) => (
        <li key={f.dockId}>
          {featureName(f.dockId)}:{' '}
          {f.open ? `${count(f.open, 'thing')} still unfinished` : 'nothing unfinished'}
        </li>
      ))}
    </ul>
  );
}
