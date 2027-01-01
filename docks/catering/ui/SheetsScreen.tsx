import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { LIST, Line, NeedsInternet, NOTE, PAGE, Waiting } from './common';
import { PATH, sheetHref, SHEETS, titleOf, type Sheet, type Sheets } from './model';
import { dayText, guestsText, minuteText } from './words';

/** What is cooked, where and when. Without prices, for everybody who works on it. */
export default function SheetsScreen({ rest }: ScreenProps) {
  const [id = ''] = rest.split('/');
  return <div className={PAGE}>{id === '' ? <List /> : <One key={id} id={id} />}</div>;
}

function List() {
  const { data, error, reload } = useServer<Sheets>(`${PATH}/sheets`, { live: true });
  if (!data) return <Waiting error={error} reload={reload} />;
  return (
    <>
      <NeedsInternet />
      {data.sheets.length === 0 ? (
        <Empty title="No events to come">
          An event appears here once its customer agreed to the quote.
        </Empty>
      ) : (
        <ul aria-label="Events to come" className={LIST}>
          {data.sheets.map((one) => (
            <Line
              key={one.id}
              href={sheetHref(one.id)}
              name={titleOf(one)}
              under={`${dayText(one.day)}, ${minuteText(one.minute)}`}
              end={guestsText(one.guests)}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function One({ id }: { id: string }) {
  const { data, error, reload } = useServer<{ sheet: Sheet }>(`${PATH}/sheets/${id}`, {
    live: true,
  });
  if (error?.status === 404) {
    return (
      <>
        <PageHeader title="Event" back={SHEETS} />
        <Empty title="This event is not on">It was cancelled, or is not agreed yet.</Empty>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <PageHeader title="Event" back={SHEETS} />
        <Waiting error={error} reload={reload} />
      </>
    );
  }
  const { sheet } = data;
  return (
    <>
      <PageHeader title={titleOf(sheet)} back={SHEETS}>
        <Button look="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </PageHeader>
      <NeedsInternet />
      <h2 className="hidden text-headline print:block">{titleOf(sheet)}</h2>
      {sheet.mayChange && (
        <p role="status" className={NOTE}>
          A change is being agreed with the customer. This is what was agreed so far.
        </p>
      )}
      <section aria-label="When and where" className="panel p-4">
        <p className="figure text-display">{guestsText(sheet.guests)}</p>
        <p className="text-title">
          {dayText(sheet.day)}, {minuteText(sheet.minute)}
        </p>
        {sheet.place !== null && <p className="break-words whitespace-pre-line">{sheet.place}</p>}
      </section>
      {sheet.notes !== null && (
        <section aria-labelledby="notes" className="flex flex-col gap-2">
          <h2 id="notes" className="text-title">
            Notes
          </h2>
          <p className="panel p-4 break-words whitespace-pre-line">{sheet.notes}</p>
        </section>
      )}
      <section aria-labelledby="dishes" className="flex flex-col gap-2">
        <h2 id="dishes" className="text-title">
          What to bring
        </h2>
        <ul className={LIST}>
          {sheet.lines.map((line, i) => (
            <li key={i} className="flex gap-3 px-4 py-3">
              <span className="min-w-0 grow">
                <span className="block text-label-lg break-words">{line.name}</span>
                {line.note !== null && <span className="block break-words">{line.note}</span>}
              </span>
              <span className="figure shrink-0 text-title">{line.count ?? sheet.guests}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
