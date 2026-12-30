import {
  createRazorpay,
  PayError,
  type NewOrder,
  type Payment,
  type PayService,
  type Token,
} from './razorpay';

const words = 'abcdefghijklmnopqrstuvwxyz';
export const newId = (kind: string) =>
  `${kind}_${Array.from({ length: 14 }, () => words[Math.floor(Math.random() * 26)]).join('')}`;

/**
 * For tests only: the payment service, as far as we use it. It remembers what it was asked. No real
 * money, no keys, no requests.
 */
export class Bank implements PayService {
  readonly keyId = 'rzp_test_example0000';
  readonly secret = 'made-up';
  readonly #real = createRazorpay({
    keyId: this.keyId,
    keySecret: 'made-up',
    webhookSecret: this.secret,
  });
  orders = new Map<string, NewOrder & { tries: Payment[] }>();
  tokens = new Map<string, Token>();
  charges: { orderId: string; amountPaise: number; phone: string; tokenId: string }[] = [];
  refunds = new Map<string, { id: string; paise: number; status: 'pending' | 'processed' }>();
  gone: string[] = [];
  customers: { phone: string }[] = [];
  /** What the next charges do. */
  onCharge: 'captured' | 'failed' | 'created' | 'silent' | 'refused' = 'captured';
  failure = 'insufficient_funds';
  /** The answer to a charge is lost, whatever became of it. */
  loseAnswer = false;
  down = false;
  refuseNotice = false;

  constructor(
    private readonly now: () => number,
    readonly live = false,
  ) {}
  #up() {
    if (this.down) throw new PayError('unknown', 'no_answer');
  }
  order(id: string) {
    const found = this.orders.get(id);
    if (found === undefined) throw new Error('No such order');
    return found;
  }
  /** Somebody pays on the payment page. */
  pay(orderId: string, over: Partial<Payment> = {}): string {
    const id = newId('pay');
    this.order(orderId).tries.push({
      id,
      status: 'captured',
      amountPaise: this.order(orderId).amountPaise,
      inRupees: true,
      tokenId: null,
      failure: null,
      ...over,
    });
    return id;
  }
  token_(status: Token['status'] = 'confirmed', last4 = '1111'): string {
    const id = newId('token');
    this.tokens.set(id, { status, last4, network: 'Visa' });
    return id;
  }
  isFromService(body: Uint8Array, signature: string) {
    return this.#real.isFromService(body, signature);
  }
  async createCustomer({ phone }: { phone: string }) {
    this.#up();
    this.customers.push({ phone });
    return newId('cust');
  }
  async createOrder(order: NewOrder) {
    this.#up();
    if (order.notice !== undefined && this.refuseNotice) {
      throw new PayError('refused', 'bad_request_error', 400);
    }
    const id = newId('order');
    this.orders.set(id, { ...order, tries: [] });
    return id;
  }
  async payments(orderId: string) {
    this.#up();
    return [...this.order(orderId).tries];
  }
  async capture(paymentId: string) {
    this.#up();
    for (const { tries } of this.orders.values()) {
      const at = tries.findIndex((p) => p.id === paymentId);
      const found = tries[at];
      if (found !== undefined) tries[at] = { ...found, status: 'captured' };
    }
  }
  async charge(asked: { orderId: string; amountPaise: number; phone: string; tokenId: string }) {
    this.charges.push(asked);
    const { notice } = this.order(asked.orderId);
    if (notice === undefined || notice.chargeAt.getTime() > this.now())
      throw new Error('Too early');
    if (this.onCharge === 'refused') throw new PayError('refused', 'invalid_token', 400);
    if (this.onCharge !== 'silent') {
      this.pay(asked.orderId, {
        status: this.onCharge,
        failure: this.onCharge === 'failed' ? this.failure : null,
      });
    }
    if (this.loseAnswer || this.onCharge === 'silent') throw new PayError('unknown', 'no_answer');
  }
  async token(_customer: string, tokenId: string) {
    this.#up();
    const found = this.tokens.get(tokenId);
    if (found === undefined) throw new PayError('refused', 'bad_request_error', 400);
    return found;
  }
  async endToken(method: 'card' | 'upi', _customer: string, tokenId: string) {
    this.#up();
    this.gone.push(tokenId);
    const found = this.tokens.get(tokenId);
    if (found?.status === 'cancelled') throw new PayError('refused', 'bad_request_error', 400);
    if (method === 'card') this.tokens.delete(tokenId);
    else if (found !== undefined) this.tokens.set(tokenId, { ...found, status: 'ending' });
  }
  async refund(_payment: string, paise: number, key: string) {
    this.#up();
    const refund = this.refunds.get(key) ?? { id: newId('rfnd'), paise, status: 'processed' };
    this.refunds.set(key, refund);
    return refund;
  }
  async readRefund(_payment: string, refundId: string) {
    this.#up();
    const found = [...this.refunds.values()].find((r) => r.id === refundId);
    if (found === undefined) throw new PayError('refused', 'bad_request_error', 400);
    return found;
  }
}
