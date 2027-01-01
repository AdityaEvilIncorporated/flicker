import { Empty, Table } from '@flicker/ui';
import { CHANGE, rateName, REGIME, type TaxPage, type Taxes, type TaxRate } from '../figures';
import { Hint, LINK, Money, Part } from './common';
import { exact, pageHref, rupees } from './model';

export function Tax({ data, period }: { data: TaxPage; period: string }) {
  const { taxes, changes } = data;
  if (taxes === null && changes.length === 0) {
    return (
      <Empty title="No tax or changes to show">
        Turn on Billing to see tax, discounts and refunds.
      </Empty>
    );
  }
  return (
    <>
      {taxes && <Rates taxes={taxes} />}
      <Part bare title="Changed or taken off">
        <div className="max-w-2xl">
          <Table
            caption="Changed or taken off"
            rows={[...changes]}
            rowKey={(c) => c.kind}
            columns={[
              {
                head: 'What',
                cell: ({ kind, count }) =>
                  count === 0 ? (
                    CHANGE[kind]
                  ) : (
                    <a href={pageHref('tax', period, kind)} className={LINK}>
                      {CHANGE[kind]}
                    </a>
                  ),
              },
              {
                head: 'Times',
                numeric: true,
                cell: (c) => (
                  <span className="tabular-nums">{c.count.toLocaleString('en-IN')}</span>
                ),
              },
              {
                head: 'Amount',
                numeric: true,
                cell: (c) => <span className="tabular-nums">{exact(c.amountPaise)}</span>,
              },
            ]}
          />
        </div>
      </Part>
    </>
  );
}

function Rates({ taxes }: { taxes: Taxes }) {
  const { rates, all, credited, withoutGst } = taxes;
  const off = credited.cgstPaise + credited.sgstPaise + credited.vatPaise;
  if (rates.length === 0 && withoutGst.length === 0) {
    return <Empty title="No bills on these days" />;
  }
  const amount = (head: string, of: (rate: TaxRate) => number) => ({
    ...{ head, numeric: true },
    cell: (r: TaxRate) => <span className="tabular-nums">{exact(of(r))}</span>,
  });
  const hasVat = rates.some((r) => r.kind === 'vat');
  return (
    <Part bare title="Tax collected">
      <div className="flex max-w-2xl flex-col gap-3">
        {rates.length > 0 && (
          <>
            <Table
              caption="Tax by rate"
              rows={[...rates]}
              rowKey={rateName}
              columns={[
                {
                  head: 'Rate',
                  cell: (r) => <span className="whitespace-nowrap">{rateName(r)}</span>,
                },
                amount('Sales', (r) => r.taxablePaise),
                amount('CGST', (r) => r.cgstPaise),
                amount('SGST', (r) => r.sgstPaise),
                ...(hasVat ? [amount('VAT', (r) => r.vatPaise)] : []),
              ]}
            />
            <dl className="panel px-3 py-2 sm:px-4">
              <Money name="GST together" paise={all.cgstPaise + all.sgstPaise} />
              {hasVat && <Money name="VAT together" paise={all.vatPaise} />}
            </dl>
          </>
        )}
        {withoutGst.length > 0 && (
          <dl className="panel px-3 py-2 sm:px-4">
            {withoutGst.map(({ regime, taxablePaise }) => (
              <Money key={regime} name={REGIME[regime]} paise={taxablePaise} />
            ))}
          </dl>
        )}
        {off > 0 && (
          <Hint>
            Credit notes of these days took off {rupees(off)} of tax. It is already left out above.
          </Hint>
        )}
      </div>
    </Part>
  );
}
