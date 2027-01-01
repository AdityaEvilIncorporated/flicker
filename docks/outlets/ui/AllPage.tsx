import { leaveTo, useServer } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import {
  Hint,
  LIST,
  PAGE,
  PriceFields,
  Problem,
  problemText,
  useSend,
  useWork,
  Waiting,
} from './common';
import {
  OUTLETS_PATH,
  pricesHref,
  pricesText,
  readTyped,
  refusalOf,
  samePrices,
  typedOf,
  type PriceEverywhere,
} from './model';

/** One price for all outlets. It says first which change and which keep their own. */
export function AllPage({
  from,
  targetId,
  canChange,
}: {
  from: string;
  targetId: string;
  canChange: boolean;
}) {
  const { data, error, reload } = useServer<PriceEverywhere>(`${OUTLETS_PATH}/prices/${targetId}`);
  const [round, setRound] = useState(0);
  const title = data
    ? [data.name, ...(data.size === null ? [] : [data.size])].join(', ')
    : 'Price for all outlets';
  return (
    <div className={PAGE}>
      <PageHeader title={title} back={pricesHref(from)} />
      {data ? (
        // Drawn again with what somebody else saved, so that nobody ticks a price they never saw.
        <Everywhere
          key={`${round} ${JSON.stringify(data)}`}
          {...{ data, from, targetId, canChange }}
          changed={round > 0}
          onChangedByOther={() => {
            setRound((n) => n + 1);
            reload();
          }}
        />
      ) : (
        <Waiting error={error} reload={() => reload()} />
      )}
    </div>
  );
}

function Everywhere({
  data,
  from,
  targetId,
  canChange,
  changed,
  onChangedByOther,
}: {
  data: PriceEverywhere;
  from: string;
  targetId: string;
  canChange: boolean;
  changed: boolean;
  onChangedByOther: () => void;
}) {
  const toast = useToast();
  const send = useSend();
  const { run, busy } = useWork();
  const [typed, setTyped] = useState(() => typedOf(data.shared));
  const [replace, setReplace] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState(
    changed ? 'Somebody changed a price just now. This is how it is now.' : undefined,
  );
  const { prices: read, wrong } = readTyped(typed);
  const prices = read ?? undefined;
  const follow = data.outlets.filter((o) => o.own === null);
  const own = data.outlets.flatMap(({ own: price, ...o }) =>
    price === null ? [] : [{ ...o, own: price }],
  );
  const now = prices === undefined ? undefined : pricesText(prices);
  const before = pricesText(data.shared);
  const isNew = prices !== undefined && !samePrices(prices, data.shared);

  const save = () => {
    if (prices === undefined) return;
    setProblem(undefined);
    void run(
      async () => {
        await send('/prices', {
          ...{ targetId, was: data.shared, prices },
          replace: own
            .filter((o) => replace.includes(o.outletId))
            .map(({ outletId, own: price }) => ({ outletId, own: price })),
        });
        toast(`${data.name} now costs ${pricesText(prices)}`);
        leaveTo(pricesHref(from));
      },
      (error) => {
        if (refusalOf(error)?.reason === 'changed_by_someone') onChangedByOther();
        else setProblem(problemText(error));
      },
    );
  };
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <section aria-label="Price on the menu" className="panel flex flex-col gap-3 p-4">
        <h2 className="text-title">Price on the menu</h2>
        {canChange ? (
          <PriceFields
            typed={typed}
            wrong={read === null ? { price: 'Type a price.' } : wrong}
            channels={['dine_in', 'parcel', 'delivery']}
            perKg={data.soldBy === 'weight'}
            onChange={setTyped}
          />
        ) : (
          <p>{before}</p>
        )}
      </section>
      <section aria-label="Uses the menu price" className="flex flex-col gap-2">
        <h2 className="text-title">{isNew ? 'These change' : 'These use the menu price'}</h2>
        {follow.length === 0 ? (
          <Hint>Every outlet has its own price for this.</Hint>
        ) : (
          <ul className={LIST}>
            {follow.map((o) => (
              <li key={o.outletId} className="flex min-h-14 items-center gap-3 px-4 py-2">
                <span className="min-w-0 grow break-words text-label-lg">{o.name}</span>
                <span className="text-right">{isNew ? `${before} to ${now}` : before}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {own.length > 0 && (
        <section aria-label="Have their own price" className="flex flex-col gap-2">
          <div>
            <h2 className="text-title">These keep their own price</h2>
            {canChange && <Hint>Tick one to give it the menu price instead.</Hint>}
          </div>
          <ul className={LIST}>
            {own.map((o) => {
              const ticked = replace.includes(o.outletId);
              const price = pricesText(o.own);
              return (
                <li key={o.outletId} className="px-4 py-2">
                  <Checkbox
                    label={o.name}
                    hint={ticked ? `${price} to ${now ?? 'the menu price'}` : `Keeps ${price}`}
                    checked={ticked}
                    disabled={!canChange}
                    onChange={(on) =>
                      setReplace(
                        on
                          ? [...replace, o.outletId]
                          : replace.filter((outletId) => outletId !== o.outletId),
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <Problem text={problem} />
      {canChange && (
        <div className="footbar">
          <Button
            type="submit"
            busy={busy}
            disabled={prices === undefined || (!isNew && replace.length === 0)}
          >
            Save price
          </Button>
        </div>
      )}
    </form>
  );
}
