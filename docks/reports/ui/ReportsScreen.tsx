import { replacePage, useOnline, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, Select, Tabs, useToast } from '@flicker/ui';
import { useState, type ReactNode } from 'react';
import {
  CHANGE,
  CHANGE_KINDS,
  type Hours as HourFigures,
  type Items as ItemFigures,
  type Span,
  type Summary as SummaryFigures,
  type TaxPage,
} from '../figures';
import { ChangesPage } from './ChangesPage';
import { LINK, Report } from './common';
import { downloadExcel } from './download';
import { Hours } from './Hours';
import { Items } from './Items';
import {
  PAGES,
  pageHref,
  periodOf,
  PRESETS,
  query,
  readPeriod,
  REPORTS_PATH,
  spanProblem,
  spanText,
  timeText,
  today,
  type Page,
} from './model';
import { Summary } from './Summary';
import { Tax } from './Tax';

const OPTIONS = [...PRESETS, { value: 'other', label: 'Other days' }];

/** The address says which page, which days and, for changes, which kind. */
export default function ReportsScreen({ canChange, rest }: ScreenProps) {
  const [name = '', given = '', of = ''] = rest.split('/');
  const page = PAGES.find((p) => p === name) ?? 'summary';
  const { preset, ...span } = readPeriod(given, today());
  const period = preset === 'other' ? periodOf(span) : preset;
  const kind = page === 'tax' ? CHANGE_KINDS.find((k) => k === of) : undefined;
  const title = kind === undefined ? 'Reports' : CHANGE[kind];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <PageHeader title={title} back={kind && pageHref('tax', period)}>
        {kind === undefined && <TakeAlong span={span} canChange={canChange} />}
      </PageHeader>
      <h1 className="hidden text-headline print:block">
        {title}, {spanText(span)}
      </h1>
      <Period key={period} preset={preset} span={span} page={page} kind={kind} />
      {kind === undefined ? (
        <Pages page={page} period={period} span={span} />
      ) : (
        <ChangesPage key={`${kind} ${period}`} kind={kind} span={span} />
      )}
    </div>
  );
}

function TakeAlong({ span, canChange }: { span: Span; canChange: boolean }) {
  const online = useOnline();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadExcel(span);
    } catch {
      toast('The Excel file did not download. Try again.', { failed: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {canChange && online && (
        <Button look="secondary" busy={busy} onClick={() => void download()}>
          Download Excel
        </Button>
      )}
      <Button look="secondary" onClick={() => window.print()}>
        Print or PDF
      </Button>
    </>
  );
}

function Period({
  preset,
  span,
  page,
  kind,
}: {
  preset: string;
  span: Span;
  page: Page;
  kind: string | undefined;
}) {
  const [days, setDays] = useState(span);
  const [isOther, setIsOther] = useState(preset === 'other');
  const problem = spanProblem(days);
  const show = (period: string) => replacePage(pageHref(page, period, kind));
  return (
    <div className="flex flex-wrap items-end gap-3 print:hidden">
      <Select
        label="Days"
        value={isOther ? 'other' : preset}
        options={OPTIONS}
        onChange={(value) => (value === 'other' ? setIsOther(true) : show(value))}
        className="w-44"
      />
      {isOther ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (problem === undefined) show(periodOf(days));
          }}
        >
          <Field
            label="From"
            type="date"
            value={days.fromDay}
            max={today()}
            onChange={(e) => setDays({ ...days, fromDay: e.target.value })}
          />
          <Field
            label="To"
            type="date"
            value={days.toDay}
            max={today()}
            onChange={(e) => setDays({ ...days, toDay: e.target.value })}
          />
          <Button
            type="submit"
            look="secondary"
            disabled={problem !== undefined || periodOf(days) === periodOf(span)}
          >
            Show
          </Button>
          {problem !== undefined && (
            <p role="alert" className="w-full">
              {problem}
            </p>
          )}
        </form>
      ) : (
        <p className="flex min-h-touch items-center text-on-surface-variant">{spanText(span)}</p>
      )}
    </div>
  );
}

function Pages({ page, period, span }: { page: Page; period: string; span: Span }) {
  const path = (name: string) => `${REPORTS_PATH}/${name}?${query(span)}`;
  const end = (report: { loadedAt: number | undefined; reload: () => void; error: unknown }) =>
    report.loadedAt !== undefined && (
      <p className="text-on-surface-variant">
        {report.error === undefined ? 'As of' : 'Could not update. This is from'}{' '}
        {timeText(report.loadedAt)}.{' '}
        <button
          type="button"
          onClick={() => report.reload()}
          className={`min-h-touch print:hidden ${LINK}`}
        >
          Update
        </button>
      </p>
    );
  const tab = (id: Page, label: string, content: ReactNode) => ({ id, label, content });
  return (
    <div className="[&_[role=tablist]]:print:hidden">
      <Tabs
        label="Report"
        value={page}
        onChange={(id) => replacePage(pageHref(PAGES.find((p) => p === id) ?? 'summary', period))}
        tabs={[
          tab(
            'summary',
            'Summary',
            <Report<SummaryFigures> path={path('summary')} onLoaded={end}>
              {(data) => <Summary data={data} />}
            </Report>,
          ),
          tab(
            'items',
            'Items',
            <Report<ItemFigures> path={path('items')} onLoaded={end}>
              {(data) => <Items data={data} />}
            </Report>,
          ),
          tab(
            'hours',
            'Hours',
            <Report<HourFigures> path={path('hours')} onLoaded={end}>
              {(data) => <Hours data={data} />}
            </Report>,
          ),
          tab(
            'tax',
            'Tax',
            <Report<TaxPage> path={path('taxes')} onLoaded={end}>
              {(data) => <Tax data={data} period={period} />}
            </Report>,
          ),
        ]}
      />
    </div>
  );
}
