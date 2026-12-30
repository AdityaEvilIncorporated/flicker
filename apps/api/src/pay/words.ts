import type { control } from '@flicker/db';

type Order = typeof control.payOrders.$inferSelect;

const day = (at: Date | string) =>
  new Date(typeof at === 'string' ? `${at}T00:00:00+05:30` : at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

/** What a payment was for: "Setup ₹5,000. 5 Jan 2027 to 4 Feb 2027 ₹1,198." */
function lines({ amountPaise, setupPaise, periodFrom, periodTo }: Order): string {
  const days =
    periodFrom !== null && periodTo !== null
      ? `${day(periodFrom)} to ${day(periodTo)}: ${rupees(amountPaise - setupPaise)}. `
      : '';
  return `${setupPaise > 0 ? `Setup: ${rupees(setupPaise)}. ` : ''}${days}`.trim();
}

const REASONS: Readonly<Record<string, string>> = {
  insufficient_funds: 'not enough balance',
  mandate_expired: 'the approval has expired',
  mandate_cancelled: 'the approval was turned off at the bank',
  mandate_paused: 'the approval is paused at the bank',
  card_expired: 'the card has expired',
  card_declined: 'the bank declined the card',
  payment_declined: 'the bank declined the payment',
};

export interface Mail {
  readonly subject: string;
  readonly text: string;
}

/** The email about an order, sent once for each outcome. The restaurant is never named. */
export function orderMail(
  order: Order,
  name: string,
  more: { readonly last4: string | null; readonly nextTry: string | null },
): Mail | undefined {
  const open = `Open ${name} and sign in with this email address to see your plan.`;
  const amount = rupees(order.amountPaise);
  const card = more.last4 === null ? '' : ` from your card ending ${more.last4}`;
  if (order.status === 'waiting' && order.chargeAt !== null) {
    return {
      subject: `${name}: ${amount} on ${day(order.chargeAt)}`,
      text: `We will take ${amount}${card} on ${day(order.chargeAt)}. ${lines(order)} To pay another way, or to turn autopay off, do it before that day. ${open}`,
    };
  }
  if (order.status === 'paid' && order.counted === true) {
    return {
      subject: `${name}: Receipt for ${amount}`,
      text: `Thank you. We received ${amount} on ${day(order.paidAt ?? new Date())}. ${lines(order)} Payment number: ${order.paymentId ?? ''}. ${open}`,
    };
  }
  if (order.status === 'paid' && order.periodFrom === null && order.setupPaise === 0)
    return undefined;
  if (order.status === 'paid') {
    return {
      subject: `${name}: You paid twice`,
      text: `We received ${amount} for something that was already paid. We will send it back to you. Payment number: ${order.paymentId ?? ''}. ${open}`,
    };
  }
  if (order.status === 'failed' && order.kind === 'monthly') {
    const reason = REASONS[order.failure ?? ''];
    return {
      subject: `${name}: ${amount} could not be taken`,
      text: `We could not take ${amount}${card}${reason === undefined ? '' : `: ${reason}`}. ${
        more.nextTry === null
          ? 'We will not try again by ourselves.'
          : `We try again on ${day(more.nextTry)}.`
      } You can also pay now, or use another card. ${open}`,
    };
  }
  return undefined;
}

export function autopayEndedMail(name: string): Mail {
  return {
    subject: `${name}: Autopay is off`,
    text: `Your bank says that autopay for ${name} was turned off, so we do not charge you by ourselves any more. Your plan goes on. Open ${name} and sign in with this email address to pay, or to turn autopay on again.`,
  };
}

export function refundMail(name: string, paise: number): Mail {
  return {
    subject: `${name}: Refund of ${rupees(paise)}`,
    text: `We sent ${rupees(paise)} back to the card or account you paid with. Banks usually take a few working days to show it.`,
  };
}
