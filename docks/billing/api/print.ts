import { randomUUID } from 'node:crypto';
import type { BillSlip, CallAnswer, PrintingCalls, printingCalls } from '@flicker/schemas';
import { toView, type Bill } from './store';

/**
 * Bills go to the Printing dock, if there is one. Whatever it answers, and also when it breaks, the
 * bill is saved: a sale never stops for paper.
 *
 * A bill never changes, but its service charge may be taken off and it may be voided. Then the paper
 * says something else, so each of these is a slip of its own, and one that did not come out yet with
 * the old words never does.
 */

type Printing = Pick<PrintingCalls, 'print' | 'withdraw'>;
/** What came of asking. `losesText`: the printer cannot write all of it, so tell the person. */
export interface Asked {
  /** As Printing says, or `not_asked`: it did not work, so there will be no paper. */
  readonly state:
    Extract<CallAnswer<typeof printingCalls.print>, { ok: true }>['value']['state'] | 'not_asked';
  readonly copy: boolean;
  readonly losesText: boolean;
}

/** Printing forgets a slip after 15 days, and with it whether it came out. */
const REMEMBERED_MS = 14 * 24 * 60 * 60_000;
const MAX_NAME = 120;
const MAX_ADDRESS = 500;
const clip = (text: string, max: number) => text.slice(0, max).trim();

/** The bill as the guest gets it. Every amount is the bill's own. */
export function toSlip(bill: Bill): BillSlip {
  const view = toView(bill);
  const { business, discount, serviceCharge } = view;
  const { cgstPaise, sgstPaise, vatPaise } = view;
  // What the lines add up to is more than the total by the tax that the prices have in them.
  const includedTaxPaise =
    view.subtotalPaise -
    (discount?.amountPaise ?? 0) +
    (serviceCharge?.amountPaise ?? 0) +
    (cgstPaise + sgstPaise + vatPaise) +
    view.roundOffPaise -
    view.totalPaise;
  return {
    kind: 'bill',
    business: {
      name: clip(business.name, MAX_NAME),
      address: clip(
        [business.legalName, business.address].filter((v) => v !== business.name).join(', '),
        MAX_ADDRESS,
      ),
      gstin: business.gstin,
      fssai: business.fssai,
    },
    regime: view.regime,
    number: view.number,
    issuedAt: view.issuedAt,
    serviceCode: view.serviceCode,
    buyer:
      view.buyer === null
        ? null
        : {
            name: clip(view.buyer.name, MAX_NAME),
            address: view.buyer.address,
            gstin: view.buyer.gstin,
          },
    place: view.label === null ? null : { kind: 'label', name: view.label },
    lines: view.lines.map((l) => {
      const extras = l.choices.map((c) => (c.count > 1 ? `${c.name} x${c.count}` : c.name));
      const inBrackets = [...(l.variantName === null ? [] : [l.variantName]), ...extras].join(', ');
      return {
        name: l.name,
        variantName: inBrackets === '' ? null : clip(inBrackets, MAX_NAME),
        amount: l.amount,
        unitPaise: l.unitPaise,
        linePaise: l.linePaise,
      };
    }),
    subtotalPaise: view.subtotalPaise,
    discount:
      discount === null
        ? null
        : {
            label: discount.type === 'percent' ? `Discount ${discount.value}%` : 'Discount',
            amountPaise: discount.amountPaise,
          },
    serviceCharge:
      serviceCharge === null
        ? null
        : {
            percent: serviceCharge.percent,
            amountPaise: serviceCharge.amountPaise,
            takenOffPaise: serviceCharge.takenOff?.amountPaise ?? null,
          },
    taxes: view.taxes.map((t) => ({ rate: t.rate, cgstPaise: t.cgst, sgstPaise: t.sgst })),
    vat: view.vatTotals.map((v) => ({ rate: v.rate, vatPaise: v.vat })),
    includedTaxPaise,
    roundOffPaise: view.roundOffPaise,
    totalPaise: view.totalPaise,
    // Taking payments is a dock of its own (D04).
    payments: [],
    changePaise: 0,
    void: view.void !== null,
  };
}

/** Its slips so far, the one that is right now last. The first is the bill as it was made. */
const slipsOf = ({ chargeOff, voided }: Bill): readonly (string | null)[] => [
  null,
  ...(chargeOff === null ? [] : [chargeOff.id]),
  ...(voided === null ? [] : [voided.id]),
];

/** Printing may break in any way. Its own part of the transaction is undone then, and only that. */
async function orNothing<T>(ask: () => Promise<T>): Promise<T | undefined> {
  try {
    return await ask();
  } catch {
    return undefined;
  }
}

async function ask(
  printing: Printing,
  bill: Bill,
  { asked, copy }: { readonly asked: boolean; readonly copy: boolean },
): Promise<Asked | null> {
  const answer = await orNothing(() =>
    printing.print({
      changeId: randomUUID(),
      thingId: bill.row.id,
      partId: slipsOf(bill).at(-1) ?? null,
      outletId: null,
      // Billing does not know whose bill it is.
      customerId: null,
      practice: false,
      asked,
      copy,
      madeOffline: bill.row.madeOffline,
      content: toSlip(bill),
    }),
  );
  if (answer?.ok !== true) {
    // Nobody prints here, so there is nothing to tell.
    if (answer?.refusal.reason === 'not_available') return null;
    return { state: 'not_asked', copy, losesText: false };
  }
  const { state, losesText } = answer.value;
  return { state, copy, losesText };
}

/** What is on the older slips is no longer right. Answers what became of each. */
async function withdrawOld(printing: Printing, bill: Bill) {
  const found = { printed: false, wanted: false, open: false };
  for (const partId of slipsOf(bill).slice(0, -1)) {
    const answer = await orNothing(() =>
      printing.withdraw({ changeId: randomUUID(), kind: 'bill', thingId: bill.row.id, partId }),
    );
    if (answer?.ok !== true) continue;
    const { state, printed } = answer.value;
    found.printed ||= printed;
    found.open ||= state === 'asking' || state === 'waiting' || state === 'failed';
    // Somebody or the restaurant's own choice had already said yes to it.
    found.wanted ||= state === 'waiting' || state === 'failed';
  }
  return found;
}

/** A new bill. One that is void from the start is not for the guest. */
export const printNew = (printing: Printing, bill: Bill): Promise<Asked | null> =>
  bill.voided !== null ? Promise.resolve(null) : ask(printing, bill, { asked: false, copy: false });

/**
 * The service charge came off, or the bill was voided. Paper that did not come out yet is replaced by
 * what is right now. When it did, staff print again if the guest wants it.
 */
export async function printChanged(printing: Printing, bill: Bill): Promise<void> {
  const old = await withdrawOld(printing, bill);
  if (bill.voided !== null || old.printed || !old.open) return;
  await ask(printing, bill, { asked: old.wanted, copy: false });
}

/**
 * Somebody pressed Print. The first paper of a bill is the bill, and every other one is a copy. So is
 * that of an old bill, because nobody knows any more whether it was printed.
 */
export async function printAgain(printing: Printing, bill: Bill, now: Date): Promise<Asked | null> {
  const old = await withdrawOld(printing, bill);
  const isOld = now.getTime() - bill.row.createdAt.getTime() > REMEMBERED_MS;
  if (!old.printed && !isOld) {
    const first = await ask(printing, bill, { asked: true, copy: false });
    // `failed` or `skipped` although somebody pressed Print: it may have come out, so Printing left it.
    const isOut = first !== null && ['printed', 'failed', 'skipped'].includes(first.state);
    if (!isOut) return first;
  }
  return ask(printing, bill, { asked: true, copy: true });
}
