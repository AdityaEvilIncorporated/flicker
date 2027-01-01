import { useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, useToast } from '@flicker/ui';
import type { ReactNode } from 'react';
import type { FilesPage as Files } from '../figures';
import { Hint, MonthPicker, NeedsInternet, PAGE, useWork, Waiting } from './common';
import { download } from './download';
import { ACCOUNTS_PATH, counted, filesHref, monthHref, rupees } from './model';

const NO_FILE: Readonly<Record<Exclude<Files['gst'], 'ready'>, string>> = {
  not_registered:
    'GSTR-1 is for restaurants that charge GST on their bills. Your details have no GSTIN, or the bills of this month had no GST.',
  no_bills: 'There are no bills in this month.',
  no_billing: 'This is made from your bills, and Billing is switched off.',
};

export function FilesPage({ month }: { month: string }) {
  const { data, error, reload } = useServer<Files>(`${ACCOUNTS_PATH}/files?month=${month}`);
  return (
    <div className={PAGE}>
      <PageHeader title="Files for the accountant" back={monthHref(month)} />
      <MonthPicker month={month} hrefOf={filesHref} />
      <p className="max-w-prose rounded bg-secondary-container p-3 text-on-secondary-container">
        Flicker does not file tax returns. An accountant must check these files before anybody uses
        them.
      </p>
      <NeedsInternet />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          <Gst files={data} />
          <Part
            title="Tally"
            about="Sales, credit notes and expenses. Import the ledgers first, as masters, and then the vouchers, as transactions. The same file again changes the vouchers and does not add them twice."
          >
            <div className="flex flex-wrap gap-2">
              <Get path="/files/tally" body={{ month, part: 'ledgers' }}>
                Ledgers
              </Get>
              <Get path="/files/tally" body={{ month, part: 'vouchers' }}>
                Vouchers
              </Get>
            </div>
            <Hint>
              Not in it: purchases from Stock, which supplier bills are for, and what customers owe
              or paid later.
            </Hint>
          </Part>
        </>
      )}
    </div>
  );
}

const Part = ({
  title,
  about,
  children,
}: {
  title: string;
  about: string;
  children: ReactNode;
}) => (
  <section aria-label={title} className="panel flex flex-col gap-4 p-4 sm:p-6">
    <div>
      <h2 className="text-title">{title}</h2>
      <Hint>{about}</Hint>
    </div>
    {children}
  </section>
);

function Gst({ files: { month, gst, sums } }: { files: Files }) {
  if (gst !== 'ready' || sums === null) {
    return <Part title="GSTR-1" about={gst === 'ready' ? '' : NO_FILE[gst]} children={null} />;
  }
  const rows: readonly (readonly [string, string])[] = [
    ['Bills with a GSTIN', String(sums.businessBills)],
    ['Other bills', String(sums.otherBills)],
    ['Credit notes', String(sums.creditNotes)],
    ['Taxable, less credit notes', rupees(sums.taxablePaise)],
    ['CGST', rupees(sums.cgstPaise)],
    ['SGST', rupees(sums.sgstPaise)],
    ...(sums.outsidePaise === 0
      ? []
      : ([['Liquor, outside GST', rupees(sums.outsidePaise)]] as const)),
  ];
  return (
    <Part
      title="GSTR-1"
      about={`From ${counted(sums.businessBills + sums.otherBills, 'bill')}, to upload on the GST portal.`}
    >
      <dl className="divide-y divide-outline-variant">
        {rows.map(([name, value]) => (
          <div key={name} className="flex items-baseline justify-between gap-4 py-2">
            <dt>{name}</dt>
            <dd className="shrink-0 tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {sums.leftOut > 0 && (
        <Hint>
          {counted(sums.leftOut, 'bill or credit note', 'bills and credit notes')} of this month{' '}
          {sums.leftOut === 1 ? 'was' : 'were'} not made under regular GST and{' '}
          {sums.leftOut === 1 ? 'is' : 'are'} left out. The table of used bill numbers still counts
          all of them, so tell your accountant.
        </Hint>
      )}
      <div>
        <Get path="/files/gst" body={{ month }}>
          Download
        </Get>
      </div>
    </Part>
  );
}

function Get({ path, body, children }: { path: string; body: object; children: ReactNode }) {
  const { run, busy } = useWork();
  const toast = useToast();
  const online = useOnline();
  return (
    <Button
      look="secondary"
      busy={busy}
      disabled={!online}
      onClick={() =>
        void run(
          () => download(path, body),
          () => toast('The file could not be made. Try again.', { failed: true }),
        )
      }
    >
      {children}
    </Button>
  );
}
