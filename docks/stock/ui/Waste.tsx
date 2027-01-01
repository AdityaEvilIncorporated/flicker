import { leaveTo, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, Select, useToast } from '@flicker/ui';
import { useState } from 'react';
import { amountText, readAmount, smallUnit, unitText, type Unit } from '../rules';
import {
  DATE,
  Foot,
  Line,
  LIST,
  PAGE,
  Pick,
  Problem,
  problemText,
  useRecordId,
  useSaveHere,
  useWork,
  Waiting,
  Why,
} from './common';
import { LIST_HREF, rupees, STOCK_PATH, today, WASTE_KIND, type Item } from './model';

const WHY = ['Spoiled', 'Expired', 'Burnt', 'Spilled', 'Sent back'] as const;

export function WastePage({
  items,
  only,
  unsent,
  reload,
}: {
  items: readonly Item[];
  only: string;
  unsent: number;
  reload: () => void;
}) {
  const [itemId, setItemId] = useState(only);
  const [text, setText] = useState('');
  const [unit, setUnit] = useState<Unit>();
  const [reason, setReason] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const saveHere = useSaveHere(unsent);
  const toast = useToast();
  const { run, busy } = useWork();

  const item = items.find((one) => one.id === itemId);
  const small = item && smallUnit(item.unit);
  const typedIn = unit ?? item?.unit ?? 'kg';
  const amount = readAmount(text, typedIn);
  const body = item && amount && reason ? { itemId, amount, reason } : undefined;
  const back = only === '' ? LIST_HREF : `${LIST_HREF}/item/${only}`;

  const save = () =>
    run(
      async () => {
        if (!body || !item) return;
        setProblem(undefined);
        const shown = `${item.name}, ${amountText(body.amount, typedIn)}`;
        const how = await saveHere(WASTE_KIND, '/wasted', { ...body, shown }, recordId(body));
        reload();
        toast(how === 'sent' ? 'Wastage saved' : 'Wastage saved on this device');
        leaveTo(back);
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Record wastage" back={back} />
      <Select
        label="What"
        value={itemId}
        options={[
          { value: '', label: 'Choose an item' },
          ...items.map((one) => ({ value: one.id, label: one.name })),
        ]}
        onChange={(id) => {
          setItemId(id);
          setUnit(undefined);
        }}
      />
      {item && (
        <div className="flex flex-col gap-3">
          <Field
            label={`How much, in ${unitText(typedIn)}`}
            inputMode="decimal"
            autoComplete="off"
            maxLength={14}
            value={text}
            onChange={(e) => setText(e.target.value)}
            {...(text.trim() !== '' && !amount ? { error: 'Type a number, such as 2.5' } : {})}
          />
          {small !== item.unit && (
            <Pick
              label="Unit"
              value={typedIn}
              options={[item.unit, small ?? item.unit].map((one) => ({
                ...{ value: one, label: unitText(one) },
              }))}
              onChange={setUnit}
            />
          )}
        </div>
      )}
      <Why usual={WHY} onChange={setReason} />
      <Problem text={problem} />
      <Foot>
        <Button block busy={busy} disabled={!body} onClick={() => void save()}>
          Save wastage
        </Button>
      </Foot>
    </div>
  );
}

interface Wasted {
  readonly itemId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly reason: string;
  readonly amount: number;
  readonly costPaise: number | null;
}

/** A month of it, so that somebody sees what it adds up to. */
export function WastedPage({ manages }: { manages: boolean }) {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const { data, error, reload } = useServer<{ wasted: Wasted[] }>(
    `${STOCK_PATH}/wasted?month=${month}`,
    { live: true, liveEveryMs: 5_000 },
  );
  const rows = data?.wasted ?? [];
  const cost = rows.reduce((sum, one) => sum + (one.costPaise ?? 0), 0);
  const unknown = rows.some((one) => one.costPaise === null);
  return (
    <div className={PAGE}>
      <PageHeader title="What was wasted" back={LIST_HREF} />
      <input
        type="month"
        aria-label="Month"
        value={month}
        max={today().slice(0, 7)}
        onChange={(e) => {
          // Some browsers have no month field and give free text.
          if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)) setMonth(e.target.value);
        }}
        className={`${DATE} self-start`}
      />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : rows.length === 0 ? (
        <Empty title="Nothing was recorded in this month" />
      ) : (
        <>
          {manages && cost > 0 && (
            <div>
              <p className="figure text-[2.5rem] leading-none">{rupees(cost)}</p>
              <p className="mt-1 text-on-surface-variant">
                Going by what you paid last
                {unknown && ', without items that were never bought here'}
              </p>
            </div>
          )}
          <ul aria-label="Wasted" className={LIST}>
            {rows.map((one) => (
              <Line
                key={`${one.itemId} ${one.reason}`}
                name={one.name}
                under={one.reason}
                end={
                  <>
                    <span className="block text-label-lg">{amountText(one.amount, one.unit)}</span>
                    {one.costPaise !== null && (
                      <span className="block text-caption text-on-surface-variant">
                        {rupees(one.costPaise)}
                      </span>
                    )}
                  </>
                }
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
