import { useServer, type ScreenProps, useSignedIn } from '@flicker/dock-sdk/ui';
import { PageHeader } from '@flicker/ui';
import type { ReactNode } from 'react';
import { EXPENSE, type MonthFigures } from '../figures';
import { Hint, MonthPicker, PAGE, SECOND, Waiting } from './common';
import { FilesPage } from './FilesPage';
import {
  ACCOUNTS_PATH,
  counted,
  expensesHref,
  filesHref,
  monthHref,
  readMonth,
  rupees,
} from './model';

export default function MonthScreen({ rest }: ScreenProps) {
  const [asked, page] = rest.split('/');
  const month = readMonth(asked);
  return page === 'files' ? <FilesPage key={month} month={month} /> : <Month month={month} />;
}

/** A name and an amount, as in an account book. */
const Row = ({
  name,
  paise,
  isSum = false,
}: {
  name: ReactNode;
  paise: number;
  /** Under a line: what the ones above come to. */
  isSum?: boolean;
}) => (
  <div
    className={`flex items-baseline justify-between gap-4 py-1.5 ${
      isSum ? 'border-t border-on-surface text-label-lg' : ''
    }`}
  >
    <dt className="min-w-0 break-words">{name}</dt>
    <dd className="shrink-0 tabular-nums">{paise < 0 ? `− ${rupees(-paise)}` : rupees(paise)}</dd>
  </div>
);

function Month({ month }: { month: string }) {
  const { can } = useSignedIn();
  const { data, error, reload } = useServer<MonthFigures>(`${ACCOUNTS_PATH}/month?month=${month}`, {
    ...{ live: true, liveEveryMs: 5_000 },
  });
  const shown = data?.month === month ? data : undefined;
  return (
    <div className={PAGE}>
      <PageHeader title="Accounts" />
      <MonthPicker month={month} hrefOf={monthHref} />
      {!shown ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          <Sheet figures={shown} />
          <div className="flex flex-wrap gap-2">
            <a href={expensesHref(month)} className={SECOND}>
              Expenses
            </a>
            {can('docks.manage') && (
              <a href={filesHref(month)} className={SECOND}>
                Files for the accountant
              </a>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Sheet({ figures }: { figures: MonthFigures }) {
  const { income, expenses, pettyPaise, purchasesPaise, spentPaise, profitPaise } = figures;
  const isLoss = profitPaise !== null && profitPaise < 0;
  const name = profitPaise === null ? 'Spent' : isLoss ? 'Estimated loss' : 'Estimated profit';
  const big = profitPaise === null ? spentPaise : Math.abs(profitPaise);
  return (
    <>
      <div className="panel flex flex-col gap-5 p-4 sm:p-6">
        <div>
          <h3 className="text-on-surface-variant">{name}</h3>
          <p className="figure text-[3rem] leading-none">{rupees(big)}</p>
        </div>
        <dl>
          {income && (
            <>
              <Row
                name={`${counted(income.bills, 'bill')}, without tax`}
                paise={income.salesPaise}
              />
              {income.refundsPaise !== 0 && (
                <Row name="Given back to guests" paise={-income.refundsPaise} />
              )}
            </>
          )}
          {expenses.map((one) => (
            <Row key={one.kind} name={EXPENSE[one.kind]} paise={-one.paise} />
          ))}
          {!!purchasesPaise && <Row name="Purchases, from Stock" paise={-purchasesPaise} />}
          {!!pettyPaise && <Row name="Petty cash, from Shifts" paise={-pettyPaise} />}
          {profitPaise !== null ? (
            <Row isSum name={name} paise={profitPaise} />
          ) : (
            <Row isSum name="Spent" paise={-spentPaise} />
          )}
        </dl>
      </div>
      <Hint>
        {income === null
          ? 'Bills come in by themselves once Billing is on. Until then this shows only what was spent.'
          : 'An estimate from your bills and the expenses written down here. It is not your tax return.'}
        {income !== null && income.taxPaise > 0 && (
          <> The {rupees(income.taxPaise)} of tax on the bills is not yours, so it is left out.</>
        )}
      </Hint>
    </>
  );
}
