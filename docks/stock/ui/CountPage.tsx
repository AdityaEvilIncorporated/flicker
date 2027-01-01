import { leaveTo, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, useToast } from '@flicker/ui';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { amountText, readAmount, unitText } from '../rules';
import {
  Foot,
  Hint,
  LIST,
  PAGE,
  Problem,
  problemText,
  useRecordId,
  useSaveHere,
  useWork,
} from './common';
import { COUNT_KIND, LIST_HREF, nameKey, whenText, type Item } from './model';

/**
 * Half a store room that is counted must survive a locked screen. It is kept while the app is open,
 * for the person who typed it only.
 */
const kept = new Map<string, Readonly<Record<string, string>>>();

function differenceText(item: Item, counted: number): string {
  const expected = `Expected ${amountText(item.amount, item.unit)}`;
  const difference = counted - item.amount;
  if (difference === 0) return `${expected}, as counted`;
  const word = difference < 0 ? 'missing' : 'more';
  return `${expected}, ${amountText(Math.abs(difference), item.unit)} ${word}`;
}

/** Somebody walks past the shelves and types what is there. What they leave empty stays as it is. */
export function CountPage({
  items,
  only,
  unsent,
  reload,
}: {
  items: readonly Item[];
  /** One item, when it is opened from its own page. */
  only: string;
  unsent: number;
  reload: () => void;
}) {
  const { person } = useSignedIn();
  const draft = `${person.key} ${only}`;
  const [typed, setTyped] = useState(() => kept.get(draft) ?? {});
  const [search, setSearch] = useState('');
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const saveHere = useSaveHere(unsent);
  const toast = useToast();
  const { run, busy } = useWork();

  const all = only === '' ? items : items.filter((one) => one.id === only);
  const counts = all.flatMap((one) => {
    const text = typed[one.id]?.trim() ?? '';
    return text === '' ? [] : [{ item: one, amount: readAmount(text, one.unit) }];
  });
  const wrong = counts.filter((one) => one.amount === undefined).length;
  const shown = all.filter((one) => nameKey(one.name).includes(nameKey(search)));
  const back = only === '' ? LIST_HREF : `${LIST_HREF}/item/${only}`;

  const type = (id: string, text: string) => {
    const next = { ...typed, [id]: text };
    kept.set(draft, next);
    setTyped(next);
  };
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        const body = {
          counts: counts.flatMap(({ item, amount }) =>
            amount === undefined ? [] : [{ itemId: item.id, amount }],
          ),
        };
        const how = await saveHere(COUNT_KIND, '/counts', body, recordId(body));
        kept.delete(draft);
        reload();
        toast(how === 'sent' ? 'Count saved' : 'Count saved on this device');
        leaveTo(back);
      },
      (error) => setProblem(problemText(error)),
    );

  return (
    <div className={PAGE}>
      <PageHeader title="Count stock" back={back} />
      {only === '' && (
        <>
          <Hint>Type what is there. What you leave empty stays as it is.</Hint>
          {all.length > 8 && (
            <Field
              label="Find an item"
              type="search"
              prefix={<Search aria-hidden className="size-5" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
        </>
      )}
      <ul aria-label="Items" className={LIST}>
        {shown.map((one) => {
          const text = typed[one.id] ?? '';
          const amount = readAmount(text, one.unit);
          const isWrong = text.trim() !== '' && amount === undefined;
          return (
            <li key={one.id} className="flex min-h-16 items-center gap-3 px-4 py-2">
              <span className="min-w-0 grow">
                <span className="block text-label-lg break-words">{one.name}</span>
                <span id={`count-${one.id}`} className="block text-caption text-on-surface-variant">
                  {isWrong
                    ? 'Type a number, such as 2.5'
                    : amount !== undefined
                      ? differenceText(one, amount)
                      : one.countedAt === null
                        ? 'Never counted'
                        : `Last counted ${whenText(one.countedAt)}`}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={`${one.name}, in ${unitText(one.unit)}`}
                  aria-describedby={`count-${one.id}`}
                  aria-invalid={isWrong || undefined}
                  value={text}
                  maxLength={14}
                  onChange={(e) => type(one.id, e.target.value)}
                  className={`h-touch w-24 rounded border bg-surface-bright px-3 text-right text-body-lg ${
                    isWrong ? 'border-error' : 'border-outline'
                  }`}
                />
                <span className="w-7 text-on-surface-variant">{unitText(one.unit)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <Hint>Nothing matches.</Hint>}
      <Problem text={problem} />
      <Foot>
        <Button
          block
          busy={busy}
          disabled={counts.length === 0 || wrong > 0}
          onClick={() => void save()}
        >
          {wrong > 0
            ? `Correct ${wrong === 1 ? '1 amount' : `${wrong} amounts`}`
            : only !== '' || counts.length === 0
              ? 'Save count'
              : `Save count, ${counts.length} of ${all.length}`}
        </Button>
      </Foot>
    </div>
  );
}
