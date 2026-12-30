// Shared with the payment page, which must stay small: nothing is imported here.

/** What the server gives to begin a payment. The payment page reads it from this tab's storage. */
export interface Start {
  readonly id: string;
  readonly keyId: string;
  readonly orderId: string;
  readonly customerId: string | null;
  readonly amountPaise: number;
  readonly recurring: boolean;
}
/** Not in the address, or a link from someone else could open a payment of theirs here. */
export const START_KEY = 'flicker.pay';
/** Where the payment page sends the owner back to. `left`: they closed it. */
export const checkHash = (id: string, left = false) =>
  `#/settings/plan/check/${id}${left ? '/left' : ''}`;
