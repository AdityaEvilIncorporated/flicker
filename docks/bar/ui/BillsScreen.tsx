import {
  callServer,
  leaveTo,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Empty, Field, PageHeader, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { METHODS, type Method } from '../rules';
import {
  Foot,
  Group,
  Hint,
  Line,
  LIST,
  NeedsInternet,
  Pair,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  ROW,
  useRecordId,
  useWork,
  Waiting,
} from './common';
import { TakeBack } from './ManagerYes';
import {
  BAR_PATH,
  billHref,
  BILLS_HREF,
  BILLS_PATH,
  exact,
  METHOD_NAMES,
  readRupees,
  rupees,
  rupeesTyped,
  tabHref,
  today,
  whenText,
  type Bill,
  type BillRow,
} from './model';
import { Sums } from './TabPage';

export default function BillsScreen({ canFinish, rest }: ScreenProps) {
  const { can } = useSignedIn();
  const [page = '', id = ''] = rest.split('/');
  if (page === 'b' && id !== '') return <BillPage key={id} id={id} canFinish={canFinish} />;
  if (page === 'month' && can('reports.view')) return <MonthPage />;
  return <List />;
}

interface Page {
  readonly bills: readonly BillRow[];
  readonly total: number;
  readonly next: string | null;
}
function List() {
  const { can } = useSignedIn();
  const { data, error, reload } = useServer<Page>(BILLS_PATH, { live: true, liveEveryMs: 5_000 });
  const [older, setOlder] = useState<readonly BillRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const { run, busy } = useWork();
  useEffect(() => {
    setOlder([]);
    setNext(data?.next ?? null);
  }, [data]);
  const more = () =>
    run(async () => {
      const page = await callServer<Page>(`${BILLS_PATH}?after=${next}`);
      setOlder([...older, ...page.bills]);
      setNext(page.next);
    });
  return (
    <div className={PAGE}>
      <PageHeader title="Bar bills" />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : (
        <>
          {can('reports.view') && (
            <ul aria-label="More" className={LIST}>
              <li>
                <a href={`${BILLS_HREF}/month`} className={`${ROW} text-label-lg text-primary`}>
                  State tax of a month
                </a>
              </li>
            </ul>
          )}
          {data.total === 0 ? (
            <Empty title="No bar bills yet">A bill is made from an open tab.</Empty>
          ) : (
            <ul aria-label="Bills" className={LIST}>
              {[...data.bills, ...older].map((one) => (
                <Line
                  key={one.id}
                  href={billHref(one.id)}
                  name={one.number}
                  under={`${whenText(one.issuedAt)}${one.tableName ? `, ${one.tableName}` : ''}`}
                  end={
                    <>
                      <span
                        className={`block ${one.state === 'void' ? 'line-through' : 'text-label-lg'}`}
                      >
                        {rupees(one.totalPaise)}
                      </span>
                      {one.state !== 'paid' && (
                        <span className="block text-caption">
                          {one.state === 'void' ? 'Void' : 'Not paid'}
                        </span>
                      )}
                    </>
                  }
                />
              ))}
            </ul>
          )}
          {next !== null && (
            <Button look="secondary" busy={busy} onClick={() => void more()}>
              Show older
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function BillPage({ id, canFinish }: { id: string; canFinish: boolean }) {
  const { can } = useSignedIn();
  const { data: bill, error, reload } = useServer<Bill>(`${BILLS_PATH}/${id}`, { live: true });
  const [isVoiding, setVoiding] = useState(false);
  const online = useOnline();
  const toast = useToast();
  if (!bill) {
    return (
      <div className={PAGE}>
        <PageHeader title="Bill" back={BILLS_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  return (
    <div className={PAGE}>
      <div className="print:hidden">
        <PageHeader title={bill.number} back={BILLS_HREF} />
      </div>
      {bill.void && (
        <p role="status" className="rounded bg-error-container p-3 text-on-error-container">
          Void since {whenText(bill.void.at)}
          {bill.void.by === null ? '' : `, by ${bill.void.by}`}: {bill.void.reason}
        </p>
      )}
      <Paper bill={bill} />
      {bill.state === 'to_pay' && canFinish && can('payments.record') && (
        <Pay
          bill={bill}
          onPaid={() => {
            toast('Paid. The tab is closed');
            reload();
          }}
        />
      )}
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button look="secondary" onClick={() => window.print()}>
          Print or save as PDF
        </Button>
        {bill.state !== 'void' && canFinish && (
          <Button look="quiet" disabled={!online} onClick={() => setVoiding(true)}>
            Make void
          </Button>
        )}
      </div>
      <TakeBack
        open={isVoiding}
        onClose={() => setVoiding(false)}
        onDone={() => {
          toast('The bill is void and its tab is open again');
          leaveTo(tabHref(bill.tabId));
        }}
        title={`Make ${bill.number} void?`}
        note={
          bill.state === 'paid'
            ? `Give ${rupees(bill.totalPaise)} back the way it was paid. The tab opens again, to be put right or closed.`
            : 'The tab opens again, to be put right or closed.'
        }
        button="Make it void"
        usual={['Wrong drinks', 'Wrong tab', 'Guest left']}
        path={`/bills/${bill.id}/void`}
        action="bills.void"
        recordId={bill.id}
        amountPaise={bill.totalPaise}
      />
    </div>
  );
}

/** The bill as the guest gets it. It names the state's tax and never GST. */
function Paper({ bill }: { bill: Bill }) {
  const { seller } = bill;
  return (
    <section
      aria-label={`Bill ${bill.number}`}
      className="paper divide-y divide-outline-variant pb-3 print:pb-0"
    >
      <div className="px-4 py-3">
        <p className="text-heading">{seller.name}</p>
        <p className="text-caption break-words text-on-surface-variant">
          {seller.legalName}, {seller.address}
          {seller.licence !== null && (
            <>
              <br />
              Liquor licence {seller.licence}
            </>
          )}
        </p>
      </div>
      <div className="flex flex-col gap-1 px-4 py-3">
        <Pair
          name={<span className="text-label-lg">Bill for alcohol</span>}
          value={whenText(bill.issuedAt)}
        />
        <Pair name={bill.number} value={bill.tableName} />
        <p className="text-caption text-on-surface-variant">
          Alcohol is outside GST. This is not a GST invoice.
        </p>
      </div>
      <ul aria-label="Drinks" className="flex flex-col gap-1 px-4 py-3">
        {bill.lines.map((one, n) => (
          <li key={n}>
            <Pair
              name={`${one.count}× ${one.name}, ${one.sizeName}`}
              value={exact(one.amountPaise)}
            />
          </li>
        ))}
      </ul>
      <Sums sums={bill} />
      {bill.paid.length > 0 && (
        <div className="flex flex-col gap-1 px-4 py-3">
          {bill.paid.map((one) => (
            <Pair
              key={one.method}
              name={`Paid by ${one.method === 'upi' ? 'UPI' : METHOD_NAMES[one.method].toLowerCase()}`}
              value={exact(one.amountPaise)}
            />
          ))}
        </div>
      )}
      {bill.state === 'void' && <p className="px-4 py-3 text-label-lg">This bill is void.</p>}
    </section>
  );
}

const SPLIT = 'split';
/** All of it at once, by one way or shared between them. */
function Pay({ bill, onPaid }: { bill: Bill; onPaid: () => void }) {
  const [way, setWay] = useState<Method | typeof SPLIT>();
  const [typed, setTyped] = useState<Readonly<Partial<Record<Method, string>>>>({});
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const online = useOnline();
  const { run, busy } = useWork();
  const shares = METHODS.map((method) => ({
    method,
    text: typed[method]?.trim() ?? '',
    amountPaise: readRupees(typed[method] ?? ''),
  }));
  const left = bill.totalPaise - shares.reduce((sum, one) => sum + (one.amountPaise ?? 0), 0);
  const isWrong = shares.some((one) => one.text !== '' && one.amountPaise === undefined);
  const parts =
    bill.totalPaise === 0
      ? []
      : way === SPLIT
        ? shares.flatMap(({ method, amountPaise }) =>
            amountPaise ? [{ method, amountPaise }] : [],
          )
        : way
          ? [{ method: way, amountPaise: bill.totalPaise }]
          : undefined;
  const isReady = parts !== undefined && (way !== SPLIT || (left === 0 && !isWrong));
  const pay = () =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/bills/${bill.id}/pay`, recordId({ parts }), { parts });
        onPaid();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <section aria-label="Payment" className="flex flex-col gap-3 print:hidden">
      <h2 className="text-title">How do they pay?</h2>
      <Pick
        label="How they pay"
        value={way}
        options={[
          ...METHODS.map((value) => ({ value, label: METHOD_NAMES[value] })),
          { value: SPLIT, label: 'More than one' },
        ]}
        onChange={setWay}
      />
      {way === SPLIT && (
        <>
          {shares.map(({ method, text, amountPaise }) => (
            <Field
              key={method}
              label={METHOD_NAMES[method]}
              prefix="₹"
              inputMode="decimal"
              autoComplete="off"
              maxLength={12}
              value={typed[method] ?? ''}
              onChange={(e) => setTyped({ ...typed, [method]: e.target.value })}
              {...(text !== '' && amountPaise === undefined
                ? { error: `Type an amount, such as ${rupeesTyped(bill.totalPaise)}` }
                : {})}
            />
          ))}
          <p role="status" className="text-label-lg">
            {left === 0
              ? 'Adds up'
              : left > 0
                ? `${rupees(left)} left`
                : `${rupees(-left)} too much`}
          </p>
        </>
      )}
      <Problem text={problem} />
      <NeedsInternet />
      <Foot>
        <Button block busy={busy} disabled={!isReady || !online} onClick={() => void pay()}>
          {rupees(bill.totalPaise)} received
        </Button>
      </Foot>
    </section>
  );
}

interface Month {
  readonly bills: number;
  readonly voided: number;
  readonly totalPaise: number;
  readonly taxPaise: number;
  readonly first: string | null;
  readonly last: string | null;
  readonly taxes: Bill['taxes'];
  readonly methods: readonly { readonly method: Method; readonly paise: number }[];
}
function MonthPage() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const isMonth = /^\d{4}-\d{2}$/.test(month);
  const shown = isMonth ? month : today().slice(0, 7);
  const { data, error, reload } = useServer<Month>(`${BAR_PATH}/month?month=${shown}`);
  return (
    <div className={PAGE}>
      <PageHeader title="State tax of a month" back={BILLS_HREF} />
      <Field
        label="Month"
        type="month"
        value={month}
        max={today().slice(0, 7)}
        onChange={(e) => setMonth(e.target.value)}
      />
      {!data ? (
        <Waiting error={error} reload={() => reload()} />
      ) : data.bills + data.voided === 0 ? (
        <Hint>No bar bills in this month.</Hint>
      ) : (
        <>
          <section aria-label="Month" className="panel flex flex-col gap-1 px-4 py-3">
            <Pair name="Bills" value={data.bills} />
            <Pair name="Void" value={data.voided} />
            <Pair soft name="Numbers" value={`${data.first} to ${data.last}`} />
            <Pair strong name="Sold" value={rupees(data.totalPaise)} />
          </section>
          <Group title="State tax" count={data.taxes.length}>
            {data.taxes.map((one) => (
              <Line
                key={one.percent}
                name={`${one.percent}%`}
                under={`On ${exact(one.taxablePaise)}`}
                end={<span className="text-label-lg">{exact(one.taxPaise)}</span>}
              />
            ))}
          </Group>
          <Group title="Paid by" count={data.methods.length}>
            {data.methods.map((one) => (
              <Line
                key={one.method}
                name={METHOD_NAMES[one.method]}
                end={<span className="text-label-lg">{exact(one.paise)}</span>}
              />
            ))}
          </Group>
          <Hint>This is no tax return. Have your accountant check it.</Hint>
        </>
      )}
    </div>
  );
}
