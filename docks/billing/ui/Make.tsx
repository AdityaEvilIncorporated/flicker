import {
  callServer,
  DockSlot,
  isNoAnswer,
  useDevice,
  useOnline,
  useSignedIn,
  type DockDevice,
} from '@flicker/dock-sdk/ui';
import type { PickedOffer } from '@flicker/schemas';
import { Button, Empty, Field, Loading, Sheet, Stepper, useToast } from '@flicker/ui';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toBillLine } from '../calc';
import type {
  BillLine,
  BillNumber,
  Buyer,
  Discount,
  OfflineBill,
  TaxRules,
} from '../offline-bodies';
import {
  ANSWER_MS,
  CARD,
  FOOT,
  Header,
  Hint,
  OfflineNote,
  openInstead,
  Pair,
  Problem,
  problemText,
  refusalOf,
  useWork,
} from './common';
import { askBilled, useBill, useMine } from './data';
import { BuyerPage } from './Buyer';
import { DiscountPage, useNeedsManager, type Allowed } from './Discount';
import { takeParty } from './handover';
import { byOrder, keepBills, readBilled } from './kept';
import { approve, ManagerPin, PinRefused, type Manager } from './ManagerPin';
import {
  billHref,
  BILLING_PATH,
  BILLS_HREF,
  exact,
  leftText,
  lineText,
  readRupees,
  rupees,
  shortNumber,
  TAX_HREF,
  type Bill,
} from './model';
import { nextNumber, type Mine } from './numbers';
import { BilledTo, Items, Sums } from './Paper';
import { fromRecord, KIND, type Billed, type ShownBill } from './shown';
import { REFUSALS } from './reasons';
import { useWhy } from './WhyField';

type Ready = Mine & {
  rules: NonNullable<Mine['rules']>;
  business: NonNullable<Mine['business']>;
};
const isReady = (mine: Mine): mine is Ready =>
  mine.series !== null && mine.rules !== null && mine.business !== null;

/** Shows `children` once this device can make a bill, and otherwise what is missing. */
export function WhenReady({
  children,
}: {
  children: (ready: Ready, device: DockDevice, refresh: () => Promise<unknown>) => ReactNode;
}) {
  const device = useDevice();
  const online = useOnline();
  const { can } = useSignedIn();
  const { mine, refresh } = useMine();
  const wait = (title: string, text: string, action?: ReactNode) => (
    <Empty title={title} action={action}>
      {text}
    </Empty>
  );
  if (!device) return wait('Not on this device', 'Bills are made on a shared device.');
  if (!mine) return <Loading />;
  if (isReady(mine)) return children(mine, device, refresh);
  if (mine.series === null || !online) {
    return wait(
      'Connect once',
      'This device can make bills without internet after it was connected once.',
    );
  }
  if (mine.business === null) {
    return wait('Legal details are missing', 'Bills need them. The owner can give them on Home.');
  }
  const mayManage = can('docks.manage');
  return wait(
    mayManage ? 'Set your tax first' : 'The tax is not set yet',
    mayManage
      ? 'Bills can be made once the tax is set.'
      : 'Ask the owner or a manager. After that you can make bills.',
    mayManage ? (
      <Button onClick={() => (window.location.hash = TAX_HREF)}>Set tax</Button>
    ) : undefined,
  );
}

interface Start {
  lines: readonly BillLine[];
  unsent: boolean;
  /** Orders of the same party that are not on it. */
  left: number;
}
interface Corrected {
  bill: ShownBill;
}

/** The lines of these orders that are still to be billed, as the server has them now. */
async function askLines(
  orderIds: readonly string[],
  corrects: ShownBill | undefined,
): Promise<Start> {
  const typed = (corrects?.lines ?? []).filter((l) => l.orderId === null);
  const answer = await callServer<{ lines: (BillLine & { position: number })[] }>(
    `${BILLING_PATH}/preview`,
    {
      method: 'POST',
      timeoutMs: ANSWER_MS,
      body: {
        orderIds,
        lines: typed.map(({ name, amount, unitPaise, taxClass }) => ({
          name,
          amount,
          unitPaise,
          taxClass,
        })),
        correctsBillId: corrects?.billId ?? null,
      },
    },
  );
  return { lines: answer.lines.map(withoutPosition), unsent: false, left: 0 };
}

const withoutPosition = (line: BillLine & { position: number }): BillLine => {
  const { position, ...rest } = line;
  void position;
  return rest;
};

const fromParty = (orderIds: readonly string[], rules: TaxRules): Start | undefined => {
  const party = takeParty(orderIds);
  return (
    party && {
      unsent: party.orders.some((o) => o.unsent),
      left: party.left,
      lines: party.orders.flatMap(({ orderId, lines }) =>
        lines.map((l) => ({
          orderId,
          lineId: l.lineId,
          name: l.name,
          variantName: l.variantName,
          choices: l.choices.map(({ name, count }) => ({ name, count })),
          amount: l.amount,
          unitPaise: l.unitPaise,
          linePaise: l.linePaise,
          taxClass: l.taxClass ?? rules.typedTaxClass,
        })),
      ),
    }
  );
};

interface MakingProps {
  orderIds: readonly string[];
  label: string | null;
  corrects?: Corrected;
  ready: Ready;
  device: DockDevice;
  refresh: () => Promise<unknown>;
}

/** The bills that have all of these lines, or undefined when something is still to be billed. */
function billsOf(lines: readonly BillLine[], billed: ReadonlyMap<string, Billed>) {
  const on = lines.map((l) => (l.lineId === null ? undefined : billed.get(l.lineId)));
  return lines.length > 0 && on.every((b) => b !== undefined) ? uniqueBills(on) : undefined;
}
const uniqueBills = (billed: Iterable<Billed>) => [
  ...new Map([...billed].map((b) => [b.billId, b])).values(),
];

function FromOrders(props: MakingProps) {
  const { orderIds, corrects, ready, refresh, device } = props;
  const [start, setStart] = useState<Start>();
  const [done, setDone] = useState<readonly Pick<Billed, 'billId' | 'number'>[]>();
  const [problem, setProblem] = useState<string>();

  /** What is still to be billed. Undefined: nothing, and the page says so. */
  const find = useCallback(
    async (party: Start | undefined): Promise<Start | undefined> => {
      if (corrects) return askLines(orderIds, corrects.bill);
      const askedAt = Date.now();
      const found = party ?? (await askLines(orderIds, undefined));
      // The server cannot know what waits on this device.
      const known = party ? undefined : byOrder(orderIds, askedAt, []);
      let billed = await readBilled(device, orderIds, known);
      // The bill may be void by now, which only the server can say.
      if (party && found.lines.some((l) => l.lineId !== null && billed.has(l.lineId))) {
        billed = await readBilled(device, orderIds, await askBilled(device, orderIds));
      }
      const all = billsOf(found.lines, billed);
      if (all) {
        setDone(all);
        return undefined;
      }
      return {
        ...found,
        lines: found.lines.filter((l) => l.lineId === null || !billed.has(l.lineId)),
      };
    },
    [orderIds, corrects, device],
  );
  const load = useCallback(async () => {
    setProblem(undefined);
    try {
      setStart(await find(corrects ? undefined : fromParty(orderIds, ready.rules)));
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.reason === 'already_billed' && refusal.billId && refusal.number) {
        return setDone([{ billId: refusal.billId, number: refusal.number }]);
      }
      if (!isNoAnswer(error)) return setProblem(problemText(error));
      const here = uniqueBills((await readBilled(device, orderIds)).values());
      if (here.length > 0 && !corrects) setDone(here);
      else setProblem('No connection. Go back and open it from the order again.');
    }
  }, [find, orderIds, corrects, ready.rules, device]);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void load();
  }, [load]);

  if (done) {
    return (
      <>
        <Header back={BILLS_HREF} title={props.label ?? 'Bill'} />
        <Empty
          title="Already billed"
          action={done.map(({ billId, number }) => (
            <Button key={billId} onClick={() => openInstead(billHref(billId))}>
              Open bill {shortNumber(number)}
            </Button>
          ))}
        >
          Nothing here is left to bill.
        </Empty>
      </>
    );
  }
  if (!start) {
    return (
      <>
        <Header back={BILLS_HREF} title={props.label ?? 'Bill'} />
        {problem === undefined ? (
          <Loading />
        ) : (
          <>
            <Problem text={problem} />
            <Button look="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </>
        )}
      </>
    );
  }
  return (
    <Draft
      {...props}
      start={start}
      onChanged={async () => {
        await refresh();
        const next = await find(undefined);
        if (next) setStart({ ...next, left: start.left });
      }}
    />
  );
}

export function MakeBill({ orderIds, label }: { orderIds: string; label: string }) {
  const [ids] = useState(() => orderIds.split(','));
  return (
    <WhenReady>
      {(ready, device, refresh) => (
        <FromOrders
          orderIds={ids}
          label={label || null}
          ready={ready}
          device={device}
          refresh={refresh}
        />
      )}
    </WhenReady>
  );
}

const NO_LINES: Start = { lines: [], unsent: false, left: 0 };

export function TypedBill() {
  return (
    <WhenReady>
      {(ready, device, refresh) => (
        <Draft
          orderIds={[]}
          label={null}
          ready={ready}
          device={device}
          refresh={refresh}
          start={NO_LINES}
          onChanged={async () => void (await refresh())}
        />
      )}
    </WhenReady>
  );
}

export function CorrectBill({ billId }: { billId: string }) {
  const { bill, error } = useBill(billId);
  const online = useOnline();
  const back = billHref(billId);
  // What is corrected is the bill that was opened, also when it is void a moment later.
  const [opened, setOpened] = useState<Corrected & { orderIds: string[] }>();
  if (bill && !opened) {
    setOpened({ bill, orderIds: [...new Set(bill.lines.flatMap((l) => l.orderId ?? []))] });
  }
  if (!opened) {
    return error ? (
      <>
        <Header back={back} title="Correct a bill" />
        <Problem text={problemText(error)} />
      </>
    ) : (
      <Loading />
    );
  }
  if (!online) {
    return (
      <>
        <Header back={back} title="Correct a bill" />
        <OfflineNote>Correcting a bill needs the internet.</OfflineNote>
      </>
    );
  }
  return (
    <WhenReady>
      {(ready, device, refresh) => (
        <FromOrders
          orderIds={opened.orderIds}
          label={opened.bill.label}
          corrects={opened}
          ready={ready}
          device={device}
          refresh={refresh}
        />
      )}
    </WhenReady>
  );
}

const WRONG = ['Wrong discount', 'Wrong items', 'Service charge', 'Wrong price', 'Business guest'];
/** Only to work out what is on the screen. The real number is taken when the bill is made. */
const NO_NUMBER: BillNumber = { series: 'A', financialYear: '0000', sequence: 1 };

function Draft({
  orderIds,
  label,
  corrects,
  ready,
  device,
  refresh,
  start,
  onChanged,
}: MakingProps & { start: Start; onChanged: () => Promise<unknown> }) {
  const { rules, business } = ready;
  const { can, person } = useSignedIn();
  const toast = useToast();
  const { run, busy } = useWork();
  const [billId] = useState(() => crypto.randomUUID());
  const [typedHere, setTyped] = useState<readonly BillLine[]>([]);
  const [allowed, setAllowed] = useState<Allowed>();
  /** The guest agreed to this percentage and to no other. */
  const [agreed, setAgreed] = useState<{ at: string; percent: number }>();
  const [page, setPage] = useState<'bill' | 'discount' | 'buyer' | 'pin'>('bill');
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  /** Sent without a clear answer: it may be saved, so only the same bill may be sent again. */
  const [tried, setTried] = useState(false);
  const maybeSaved = useRef(false);
  const number = useRef<BillNumber>(undefined);
  const voidApproval = useRef<string>(undefined);
  const { why, field } = useWhy('What was wrong', WRONG);
  const needsManager = useNeedsManager(rules);

  const old = corrects?.bill;
  const back = old ? billHref(old.billId) : BILLS_HREF;
  const isTyped = orderIds.length === 0;
  const lines = isTyped ? typedHere : start.lines;
  const percent = rules.serviceCharge?.percent;
  const agreedAt = agreed !== undefined && agreed.percent === percent ? agreed.at : undefined;

  // Whose business it is for stays when a bill is corrected.
  const [typedBuyer, setBuyer] = useState<Buyer | null>(old?.buyer ?? null);
  const mayNameBuyer = rules.regime !== 'unregistered';
  const buyer = mayNameBuyer ? typedBuyer : null;
  const bodyWith = (discount: Discount | null, charge: string | undefined): OfflineBill => ({
    number: number.current ?? NO_NUMBER,
    business,
    rules,
    label,
    lines: [...lines],
    discount,
    serviceCharge: charge === undefined ? null : { agreedAt: charge },
    buyer,
    totalPaise: 0,
  });
  const [openedAt] = useState(() => new Date().toISOString());
  const show = (discount: Discount | null, charge: string | undefined) =>
    lines.length === 0
      ? undefined
      : fromRecord({ id: billId, madeAt: openedAt, body: bodyWith(discount, charge) });

  const plain = show(null, agreedAt);
  const offer = allowed?.offer;
  /** It was chosen for another sum, and may be worth something else now. */
  const isOldOffer = offer !== undefined && offer.subtotalPaise !== plain?.subtotalPaise;
  const discount = isOldOffer ? null : (allowed?.discount ?? null);
  const bill = show(discount, agreedAt);
  const withCharge = show(discount, openedAt);
  // The yes was for one amount. If that changed, it is asked for again.
  const needsPin =
    bill !== undefined && discount !== null && offer === undefined && needsManager(bill);
  const hasPin =
    allowed?.paise === bill?.discount?.amountPaise &&
    (allowed?.approvalId !== undefined || allowed?.here !== undefined);
  const missesPin = needsPin && !hasPin;
  const pinForVoid = old !== undefined && !can('bills.void');

  async function send(total: number): Promise<Bill> {
    for (let attempt = 0; ; attempt++) {
      number.current ??= await nextNumber(device);
      try {
        const { bill } = await callServer<{ bill: Bill }>(`${BILLING_PATH}/bills`, {
          method: 'POST',
          recordId: billId,
          timeoutMs: ANSWER_MS,
          body: {
            id: billId,
            orderIds,
            lines: lines
              .filter((l) => l.orderId === null)
              .map(({ name, amount, unitPaise, taxClass }) => ({
                name,
                amount,
                unitPaise,
                taxClass,
              })),
            label,
            discount,
            ...(offer && discount ? { offer: { pickId: offer.pickId } } : {}),
            serviceCharge: agreedAt === undefined ? null : { agreedAt },
            buyer,
            number: number.current,
            totalPaise: total,
            approvalId: needsPin ? (allowed?.approvalId ?? null) : null,
            corrects: old && {
              billId: old.billId,
              reason: why,
              approvalId: voidApproval.current ?? null,
            },
          },
        });
        return bill;
      } catch (error) {
        const refusal = refusalOf(error);
        // Another tab, or a bill that the server has and this device forgot.
        if (refusal?.reason !== 'number_taken' || attempt > 1) throw error;
        number.current = await nextNumber(device, (refusal.last ?? 0) + 1);
      }
    }
  }

  const isOther = (billed: Billed | undefined) => billed !== undefined && billed.billId !== billId;
  /** The old bill as the server has it now. The answer has only the new one. */
  const replaced = ({ numbers, ...rest }: ShownBill, made: Bill): Bill => ({
    ...rest,
    numbers: { ...numbers, [made.billId]: made.number },
    void: {
      kind: 'correction',
      reason: why,
      at: made.issuedAt,
      // Without a name on this device, the page leaves out who it was.
      staffId: person.staffId ?? '',
      approvedBy: null,
      otherBillId: made.billId,
    },
  });

  const make = (manager?: Manager) =>
    run(
      async () => {
        if (!bill) return;
        setProblem(undefined);
        setPinError(undefined);
        if (old && manager) {
          voidApproval.current = await approve(manager, {
            action: 'bills.void',
            recordId: old.billId,
            amountPaise: old.totalPaise,
          });
        }
        // Another tab may have billed it, or this device while the server did not hear of it.
        if (!old && !isTyped) {
          const billed = await readBilled(device, orderIds);
          if (lines.some((l) => l.lineId !== null && isOther(billed.get(l.lineId)))) {
            return setProblem(REFUSALS.already_billed);
          }
        }
        const onlyHere = needsPin && allowed?.approvalId === undefined;
        let here = !old && (!device.online() || start.unsent || onlyHere);
        // A device cannot know whether an offer is still there, so it never saves one by itself.
        if (here && offer && discount) {
          return setProblem(
            device.online()
              ? 'The order is still being sent. Try again in a moment, or remove the offer.'
              : 'An offer needs the internet. Connect, or remove the offer to save the bill here.',
          );
        }
        if (!here) {
          try {
            const made = await send(bill.totalPaise);
            await keepBills(device, old ? [replaced(old, made), made] : [made]);
          } catch (error) {
            if (!isNoAnswer(error)) throw error;
            setTried(true);
            maybeSaved.current = true;
            if (old || (offer && discount) || (needsPin && allowed?.here === undefined)) {
              throw error;
            }
            here = true;
          }
        }
        if (here) {
          number.current ??= await nextNumber(device);
          const body = { ...bodyWith(discount, agreedAt), totalPaise: bill.totalPaise };
          await device.save(KIND.issue, body, billId, needsPin ? allowed?.here : undefined);
        }
        toast(old ? 'Bill corrected' : 'Bill made');
        openInstead(billHref(billId));
      },
      (error) => {
        if (error instanceof PinRefused) return setPinError(error.message);
        setPage('bill');
        setProblem(problemText(error));
        const reason = refusalOf(error)?.reason;
        // A clear "no": nothing was saved, so it may be changed again.
        if (reason !== undefined) {
          setTried(false);
          maybeSaved.current = false;
        }
        // The yes counts for five minutes on a device without internet.
        const isLate =
          !maybeSaved.current && (error as { code?: string }).code === 'APPROVAL_EXPIRED';
        if (reason === 'needs_approval' || isLate) {
          setAllowed((now) => now && { discount: now.discount, paise: now.paise });
        }
        if (reason?.startsWith('offer_')) setAllowed(undefined);
        if (reason === 'wrong_series' || reason === 'wrong_year' || reason === 'no_numbers_left') {
          number.current = undefined;
          void refresh().catch(() => undefined);
        }
        if (reason === 'total_changed') {
          void onChanged().catch((problem: unknown) => setProblem(problemText(problem)));
        }
      },
    );

  if (page === 'discount') {
    return (
      <DiscountPage
        billId={billId}
        rules={rules}
        tryIt={(d) => show(d, agreedAt)}
        onBack={() => setPage('bill')}
        onDone={(given) => {
          setAllowed(given);
          setProblem(undefined);
          setPage('bill');
        }}
      />
    );
  }
  if (page === 'buyer') {
    return (
      <BuyerPage
        buyer={buyer}
        onBack={() => setPage('bill')}
        onDone={(next) => {
          setBuyer(next);
          setProblem(undefined);
          setPage('bill');
        }}
      />
    );
  }
  if (page === 'pin' && old) {
    return (
      <>
        <Header back={() => setPage('bill')} title={`Correct ${shortNumber(old.number)}`} />
        <div className="rounded bg-error-container p-3 text-on-error-container">
          <p className="text-title">
            Void {shortNumber(old.number)} ({rupees(old.totalPaise)})
          </p>
          <p>
            A new bill for {rupees(bill?.totalPaise ?? 0)} takes its place. {why}.
          </p>
        </div>
        <ManagerPin
          action="bills.void"
          error={pinError}
          disabled={busy}
          onPin={(manager) => void make(manager)}
        />
      </>
    );
  }

  const title = old ? `Correct ${shortNumber(old.number)}` : (label ?? 'New bill');
  return (
    <>
      {/* Typed lines are nowhere else. */}
      <Header back={back} title={title} escape={!isTyped} />
      <OfflineNote>No internet. The bill is saved on this device and sent later.</OfflineNote>
      {old && (
        <>
          <Hint>
            The old bill is voided and a new one with a new number takes its place. It starts
            without a discount and without a service charge.
          </Hint>
          {field}
        </>
      )}
      {isTyped && (
        <TypedLines
          lines={lines}
          disabled={tried || busy}
          onChange={setTyped}
          taxClass={rules.typedTaxClass}
        />
      )}
      {start.left > 0 && <Hint>{leftText(new Set(orderIds).size, start.left)}</Hint>}
      {bill && (
        <div className={CARD}>
          <BilledTo buyer={buyer} />
          {!isTyped && <Items bill={bill} />}
          <Sums bill={bill} totalName={old ? 'New total' : 'Total'} />
        </div>
      )}
      {plain && (
        <DockSlot
          name="billing.offers"
          context={{
            subtotalPaise: String(plain.subtotalPaise),
            orderIds: orderIds.join(','),
            correctsBillId: old?.billId ?? '',
            // The part stays, with the guest who was chosen in it.
            hide: discount !== null || tried ? 'yes' : 'no',
          }}
          onPick={(picked) => {
            const { pickId, name, type, value, subtotalPaise } = picked as PickedOffer;
            const given = { type, value, reason: name };
            setAllowed({
              discount: given,
              paise: show(given, agreedAt)?.discount?.amountPaise ?? 0,
              offer: { pickId, subtotalPaise },
            });
            setProblem(undefined);
          }}
        />
      )}
      {bill && (
        <div className="grid grid-cols-2 gap-2">
          {discount !== null ? (
            <Button look="secondary" disabled={tried} onClick={() => setAllowed(undefined)}>
              {offer ? 'Remove offer' : 'Remove discount'}
            </Button>
          ) : (
            <Button
              shortcut="d"
              look="secondary"
              disabled={tried}
              onClick={() => setPage('discount')}
            >
              Discount
            </Button>
          )}
          {rules.serviceCharge !== null &&
            (agreedAt === undefined ? (
              <Button
                shortcut="s"
                look="secondary"
                disabled={tried}
                onClick={() => setAsking(true)}
              >
                Service charge
              </Button>
            ) : (
              <Button look="secondary" disabled={tried} onClick={() => setAgreed(undefined)}>
                Remove charge
              </Button>
            ))}
          {mayNameBuyer && (
            <Button
              look="secondary"
              className="odd:col-span-2"
              disabled={tried}
              onClick={() => setPage('buyer')}
            >
              Business guest
            </Button>
          )}
        </div>
      )}
      <div className={`${FOOT} mt-auto`}>
        <Problem text={problem} />
        {isOldOffer && <Problem text="The bill changed, so the offer came off. Choose it again." />}
        {agreed !== undefined && agreedAt === undefined && (
          <Problem
            text={
              percent === undefined
                ? 'The service charge was switched off, so it is not on this bill.'
                : `The service charge is now ${percent}%, so it was taken off. Ask the guest again.`
            }
          />
        )}
        {missesPin ? (
          <Button shortcut="Control+Enter" onClick={() => setPage('discount')}>
            Enter the PIN for the discount
          </Button>
        ) : (
          <Button
            shortcut="Control+Enter"
            busy={busy}
            disabled={!bill || (old !== undefined && why === '')}
            onClick={() => (pinForVoid && !tried ? setPage('pin') : void make())}
          >
            {tried
              ? 'Try again'
              : pinForVoid
                ? 'Next: manager’s PIN'
                : old
                  ? `Replace with a bill for ${rupees(bill?.totalPaise ?? 0)}`
                  : bill
                    ? `Make bill for ${rupees(bill.totalPaise)}`
                    : 'Make bill'}
          </Button>
        )}
      </div>
      <Sheet open={asking} onClose={() => setAsking(false)} title="Did the guest agree?">
        <p>A service charge is the guest’s choice. Ask first.</p>
        {withCharge?.serviceCharge && (
          <div className={`${CARD} *:px-4 *:py-3`}>
            <Pair
              name={`Service charge ${withCharge.serviceCharge.percent}%`}
              value={exact(withCharge.serviceCharge.amountPaise)}
            />
            <Pair
              name="New total, with tax"
              value={<strong>{rupees(withCharge.totalPaise)}</strong>}
            />
          </div>
        )}
        <Button
          onClick={() => {
            setAsking(false);
            void device
              .time()
              .then((now) => {
                if (percent !== undefined) setAgreed({ at: new Date(now).toISOString(), percent });
              })
              .catch(() => setProblem('This device could not tell the time. Try again.'));
          }}
        >
          Guest agreed, add it
        </Button>
        <Button
          look="secondary"
          onClick={() => {
            setAsking(false);
            setAgreed(undefined);
          }}
        >
          Leave it off
        </Button>
      </Sheet>
    </>
  );
}

/** What staff type when there is no order. */
function TypedLines({
  lines,
  disabled,
  onChange,
  taxClass,
}: {
  lines: readonly BillLine[];
  disabled: boolean;
  onChange: (lines: readonly BillLine[]) => void;
  taxClass: string;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [count, setCount] = useState(1);
  const unitPaise = readRupees(price);
  const tooMuch = unitPaise !== undefined && unitPaise > 10_000_000;
  const canAdd = name.trim() !== '' && unitPaise !== undefined && !tooMuch && !disabled;
  return (
    <>
      {lines.length > 0 && (
        <ul aria-label="Items" className={CARD}>
          {lines.map((l, i) => (
            <li key={i} className="flex min-h-14 items-center gap-2 py-1 pl-3">
              <span className="min-w-0 grow break-words text-label-lg">{lineText(l)}</span>
              <span>{rupees(l.linePaise)}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove ${l.name}`}
                className="grid size-touch shrink-0 place-items-center text-error"
                onClick={() => onChange(lines.filter((_, at) => at !== i))}
              >
                <X aria-hidden className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-3 panel p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canAdd) return;
          const amount = { unit: 'piece', count } as const;
          const typed = { name: name.trim(), amount, unitPaise, taxClass: null };
          onChange([...lines, toBillLine(typed, taxClass)]);
          setName('');
          setPrice('');
          setCount(1);
        }}
      >
        <Field
          label="Item"
          maxLength={80}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex items-end gap-3">
          <Field
            className="min-w-0 grow"
            label="Price"
            prefix="₹"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            value={price}
            error={
              price !== '' && (unitPaise === undefined || tooMuch) ? 'Check the price' : undefined
            }
            onChange={(e) => setPrice(e.target.value)}
          />
          <Stepper
            label="pieces"
            text={String(count)}
            less={count > 1 ? () => setCount(count - 1) : undefined}
            more={count < 999 ? () => setCount(count + 1) : undefined}
          />
        </div>
        <Button type="submit" look="secondary" disabled={!canAdd}>
          Add item
        </Button>
      </form>
    </>
  );
}
