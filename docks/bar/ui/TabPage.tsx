import { leaveTo, useOnline, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, useToast } from '@flicker/ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import { billOf, type BarBill } from '../calc';
import {
  Foot,
  Hint,
  NeedsInternet,
  Pair,
  PAGE,
  Pick,
  post,
  Problem,
  problemText,
  useRecordId,
  useWork,
} from './common';
import { TakeBack } from './ManagerYes';
import {
  billHref,
  exact,
  onTab,
  rupees,
  tabHref,
  TABS_HREF,
  tabTitle,
  whenText,
  type Now,
  type Tab,
  type TabLine,
} from './model';

/** What is on a tab, and what can be done with it. */
export function TabPage({
  tab,
  now,
  unsent,
  canChange,
  canFinish,
  reload,
}: {
  tab: Tab | undefined;
  now: Now;
  unsent: number;
  canChange: boolean;
  canFinish: boolean;
  reload: () => void;
}) {
  const { can } = useSignedIn();
  const online = useOnline();
  const toast = useToast();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const [removing, setRemoving] = useState<TabLine>();
  const [isNaming, setNaming] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (tab === undefined) {
    return (
      <div className={PAGE}>
        <PageHeader title="Tab" back={TABS_HREF} />
        <Empty title="This tab is closed">
          {can('bills.issue') ? 'Its bill is in Bar bills.' : 'It was paid, or nothing was on it.'}
        </Empty>
      </div>
    );
  }
  const lines = onTab(tab);
  const gone = tab.lines.filter((one) => one.removed !== null);
  const sums = billOf(lines);
  const isSent = unsent === 0;

  const act = (path: string, body: object, then: (answer: { billId?: string }) => void) =>
    run(
      async () => {
        setProblem(undefined);
        then(await post(path, recordId({ path, body }), body));
        reload();
      },
      (error) => {
        setProblem(problemText(error));
        reload();
      },
    );
  const bill = () =>
    act(`/tabs/${tab.id}/bill`, { totalPaise: sums.totalPaise }, ({ billId = '' }) =>
      leaveTo(billHref(billId)),
    );
  const close = () =>
    act(`/tabs/${tab.id}/close`, {}, () => {
      toast('Tab closed');
      leaveTo(TABS_HREF);
    });

  return (
    <div className={PAGE}>
      <PageHeader title={tabTitle(tab)} back={TABS_HREF} />
      <section aria-label="On this tab" className="panel divide-y divide-outline-variant">
        {lines.length === 0 ? (
          <p className="px-4 py-3">Nothing is on this tab.</p>
        ) : (
          <ul aria-label="Drinks" className="divide-y divide-outline-variant">
            {lines.map((one) => (
              <li key={one.id} className="flex min-h-14 items-center gap-2 py-2 pr-2 pl-4">
                <span className="min-w-0 grow">
                  <span className="block text-label-lg break-words">
                    {one.count}× {one.name}, {one.sizeName}
                  </span>
                  <span className="block text-caption text-on-surface-variant">
                    {whenText(one.at)}
                    {one.by === null ? '' : `, by ${one.by}`}
                    {one.isUnsent ? '. Not sent yet' : ''}
                  </span>
                </span>
                <span className="shrink-0">{rupees(one.unitPaise * one.count)}</span>
                {canFinish && !tab.bill && !one.isUnsent ? (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => setRemoving(one)}
                    aria-label={`Take off ${one.count} ${one.name}, ${one.sizeName}`}
                    className="grid size-touch shrink-0 place-items-center rounded disabled:opacity-40"
                  >
                    <X aria-hidden className="size-5" />
                  </button>
                ) : (
                  <span className="w-2" />
                )}
              </li>
            ))}
          </ul>
        )}
        {lines.length > 0 && <Sums sums={sums} />}
      </section>
      <Hint>
        {tab.age.by ?? 'Staff'} confirmed {whenText(tab.age.at)} that everyone is {tab.age.legalAge}{' '}
        or older.
      </Hint>
      {gone.length > 0 && (
        <section aria-label="Taken off" className="flex flex-col gap-2">
          <h2 className="text-title">Taken off</h2>
          <ul className="panel-rows divide-y divide-outline-variant">
            {gone.map((one) => (
              <li key={one.id} className="px-4 py-3">
                <Pair
                  soft
                  name={`${one.count}× ${one.name}, ${one.sizeName}`}
                  value={rupees(one.unitPaise * one.count)}
                />
                <p className="text-caption text-on-surface-variant">
                  {one.removed?.reason}
                  {one.removed?.by ? `, by ${one.removed.by}` : ''}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Problem text={problem} />
      {!isSent && online && <Hint>The bill can be made once everything here is sent.</Hint>}
      {canFinish && !tab.bill && (
        <Button look="quiet" disabled={!online || !isSent} onClick={() => setNaming(true)}>
          Change name or table
        </Button>
      )}
      <NeedsInternet />
      {tab.bill ? (
        <Foot>
          {can('bills.issue') ? (
            <Button block onClick={() => leaveTo(billHref(tab.bill?.id ?? ''))}>
              Bill {tab.bill.number}, take {rupees(tab.bill.totalPaise)}
            </Button>
          ) : (
            <Hint>The bill is made. The cashier takes the payment.</Hint>
          )}
        </Foot>
      ) : (
        (canChange || canFinish) && (
          <Foot>
            {canChange && (
              <Button
                look={can('bills.issue') && lines.length > 0 ? 'secondary' : 'primary'}
                onClick={() => leaveTo(`${tabHref(tab.id)}/add`)}
              >
                Add drinks
              </Button>
            )}
            {canFinish && lines.length === 0 && (
              <Button
                look="secondary"
                busy={busy}
                disabled={!online || !isSent}
                onClick={() => void close()}
              >
                Close tab
              </Button>
            )}
            {canFinish && lines.length > 0 && can('bills.issue') && (
              <Button busy={busy} disabled={!online || !isSent} onClick={() => void bill()}>
                Make bill, {rupees(sums.totalPaise)}
              </Button>
            )}
          </Foot>
        )
      )}
      <TakeBack
        open={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        onDone={() => {
          setRemoving(undefined);
          toast('Taken off the tab');
          reload();
        }}
        title={removing ? `Take off ${removing.count}× ${removing.name}?` : ''}
        note="It stays in the records with the reason, and counts as back in the bottle."
        button="Take it off"
        usual={['Wrong drink', 'Guest changed their mind', 'Entered twice']}
        path={`/lines/${removing?.id}/remove`}
        action="orders.cancel_accepted"
        recordId={removing?.id ?? ''}
        amountPaise={(removing?.unitPaise ?? 0) * (removing?.count ?? 0)}
      />
      {isNaming && (
        <Rename tab={tab} tables={now.tables} reload={reload} onClose={() => setNaming(false)} />
      )}
    </div>
  );
}

/** From the subtotal to the total. */
export function Sums({
  sums,
}: {
  sums: Pick<BarBill, 'subtotalPaise' | 'roundOffPaise' | 'totalPaise'> & {
    readonly taxes: BarBill['taxes'];
    readonly lines: readonly { readonly taxClass: string }[];
  };
}) {
  const isInside = sums.lines.some((one) => one.taxClass.endsWith('_incl'));
  const taxes = sums.taxes.map((one) => (
    <Pair
      soft
      key={one.percent}
      name={isInside ? `Prices include state tax ${one.percent}%` : `State tax ${one.percent}%`}
      value={exact(one.taxPaise)}
    />
  ));
  return (
    <>
      <div className="flex flex-col gap-1 px-4 py-3">
        <Pair soft name="Subtotal" value={exact(sums.subtotalPaise)} />
        {!isInside && taxes}
        {sums.roundOffPaise !== 0 && (
          <Pair soft name="Round off" value={exact(sums.roundOffPaise)} />
        )}
      </div>
      <div className="flex flex-col gap-1 px-4 py-3">
        <Pair strong name="Total" value={rupees(sums.totalPaise)} />
        {isInside && taxes}
      </div>
    </>
  );
}

const NO_TABLE = 'No table';
function Rename({
  tab,
  tables,
  reload,
  onClose,
}: {
  tab: Tab;
  tables: readonly string[];
  reload: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(tab.label ?? '');
  const [table, setTable] = useState(tab.tableName ?? NO_TABLE);
  const [problem, setProblem] = useState<string>();
  const recordId = useRecordId();
  const { run, busy } = useWork();
  const body = { label: name.trim() || null, tableName: table === NO_TABLE ? null : table };
  const listed = [...new Set([NO_TABLE, ...(tab.tableName ? [tab.tableName] : []), ...tables])];
  const save = () =>
    run(
      async () => {
        await post(`/tabs/${tab.id}/name`, recordId(body), body);
        reload();
        onClose();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Name or table"
      actions={
        <Button
          busy={busy}
          disabled={body.label === null && body.tableName === null}
          onClick={() => void save()}
        >
          Save
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {listed.length > 1 && (
          <Pick
            label="Table"
            value={table}
            options={listed.map((value) => ({ value, label: value }))}
            onChange={setTable}
          />
        )}
        <Field
          label="Name"
          maxLength={60}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}
