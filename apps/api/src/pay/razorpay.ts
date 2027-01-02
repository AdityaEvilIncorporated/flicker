import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const BASE = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 15_000;

/**
 * `refused`: the service answered that it did nothing. `unknown`: no answer, or one that does not
 * say, so it may have happened. Its own words are never kept: they can hold personal details.
 */
export class PayError extends Error {
  constructor(
    readonly kind: 'refused' | 'unknown',
    readonly code: string,
    readonly status?: number,
  ) {
    super(`Payment service: ${kind} ${code}`);
    this.name = 'PayError';
  }
}

export interface Payment {
  readonly id: string;
  readonly status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  readonly amountPaise: number;
  readonly inRupees: boolean;
  readonly tokenId: string | null;
  readonly failure: string | null;
}

export interface Token {
  /** `ending`: asked to be cancelled, and the bank has not said that it is. */
  readonly status: 'waiting' | 'confirmed' | 'paused' | 'ending' | 'cancelled' | 'rejected';
  readonly last4: string | null;
  readonly network: string | null;
  /** Why the bank said no. A code made of its words. */
  readonly failure?: string | null;
}

export interface NewOrder {
  /** Our own id. The service keeps it with the order. */
  readonly id: string;
  readonly amountPaise: number;
  readonly customerId?: string;
  /** Asks the payer to approve later charges too. */
  readonly approval?: {
    readonly method: 'card' | 'upi';
    readonly maxPaise: number;
  };
  /** Tells the payer now, and charges after that time. */
  readonly notice?: { readonly tokenId: string; readonly chargeAt: Date };
}

/** What we use of the payment service. Tests pass their own. */
export interface PayService {
  /** False with test keys. */
  readonly live: boolean;
  /** Public: the payment page needs it. */
  readonly keyId: string;
  isFromService(body: Uint8Array, signature: string): boolean;
  createCustomer(who: { name: string; email: string; phone: string }): Promise<string>;
  createOrder(order: NewOrder): Promise<string>;
  /** Every try to pay one order. */
  payments(orderId: string): Promise<Payment[]>;
  capture(paymentId: string, amountPaise: number): Promise<void>;
  charge(charge: {
    method: 'card' | 'upi';
    orderId: string;
    amountPaise: number;
    customerId: string;
    tokenId: string;
    email: string;
    phone: string;
  }): Promise<void>;
  token(customerId: string, tokenId: string): Promise<Token>;
  /** For UPI it only begins here: the bank ends it, and `token` says when. */
  endToken(method: 'card' | 'upi', customerId: string, tokenId: string): Promise<void>;
  /** The same `key` never sends money back twice. */
  refund(paymentId: string, amountPaise: number, key: string): Promise<Refund>;
  readRefund(paymentId: string, refundId: string): Promise<Refund>;
}

export interface Refund {
  readonly id: string;
  readonly status: 'pending' | 'processed' | 'failed';
}

export interface RazorpayOptions {
  readonly keyId: string;
  readonly keySecret: string;
  readonly webhookSecret: string;
  readonly fetch?: typeof fetch;
}

const APPROVAL_SECONDS = 10 * 365 * 24 * 60 * 60;

/** What a signature of the service looks like. */
export const SIGNATURE = /^[0-9a-f]{64}$/i;

/** Every state the service names. Any other is an error, so that nothing is charged on a guess. */
const STATES: Readonly<Record<string, Token['status']>> = {
  '': 'waiting',
  created: 'waiting',
  initiated: 'waiting',
  confirmed: 'confirmed',
  paused: 'paused',
  cancellation_initiated: 'ending',
  cancelled: 'cancelled',
  expired: 'cancelled',
  rejected: 'rejected',
};

const codeText = (raw: unknown) =>
  typeof raw === 'string' && /^[a-zA-Z0-9_ ]{1,60}$/.test(raw)
    ? raw.toLowerCase().replaceAll(' ', '_')
    : null;

/** A code of any sentence, for why a bank refused an approval. Long numbers could be a card's. */
const codeOf = (raw: unknown) =>
  typeof raw === 'string'
    ? raw
        .toLowerCase()
        .replace(/\d{4,}/g, ' ')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_/, '')
        .slice(0, 60)
        .replace(/_$/, '') || null
    : null;

const withId = z.object({ id: z.string() });
const payment = z.object({
  id: z.string(),
  status: z.enum(['created', 'authorized', 'captured', 'refunded', 'failed']),
  amount: z.number().int(),
  currency: z.string(),
  token_id: z.string().nullish(),
  error_reason: z.unknown().optional(),
  error_code: z.unknown().optional(),
});
const refund = z.object({
  id: z.string(),
  status: z.enum(['pending', 'processed', 'failed']),
});
const token = z.object({
  recurring_details: z
    .object({ status: z.string().nullish(), failure_reason: z.unknown().optional() })
    .nullish(),
  card: z.object({ last4: z.string().nullish(), network: z.string().nullish() }).nullish(),
});
const failed = z.object({
  error: z.object({ code: z.unknown().optional(), reason: z.unknown().optional() }),
});

export function createRazorpay(options: RazorpayOptions): PayService {
  const { keyId, keySecret, webhookSecret } = options;
  const send = options.fetch ?? fetch;
  const mode = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/.exec(keyId)?.[1];
  if (mode === undefined || keySecret === '' || webhookSecret === '') {
    throw new Error('Invalid payment settings');
  }
  const authorization = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  async function call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<T> {
    let res: Response;
    let text: string;
    try {
      res = await send(`${BASE}${path}`, {
        method,
        headers: {
          authorization,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch {
      throw new PayError('unknown', 'no_answer');
    }
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = undefined;
    }
    if (!res.ok) {
      const { error } = failed.safeParse(answer).data ?? {};
      const reason = codeText(error?.reason);
      const code = (reason === 'na' ? null : reason) ?? codeText(error?.code) ?? 'error';
      // A conflict means the same request is still being worked on; 408 and 429 say to ask again.
      const sure = res.status >= 400 && res.status < 500 && ![408, 409, 429].includes(res.status);
      throw new PayError(sure ? 'refused' : 'unknown', code, res.status);
    }
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new PayError('unknown', 'unreadable', res.status);
    return parsed.data;
  }
  const at = (id: string) => encodeURIComponent(id);

  return {
    live: mode === 'live',
    keyId,
    isFromService(body, signature) {
      if (!SIGNATURE.test(signature)) return false;
      const expected = createHmac('sha256', webhookSecret).update(body).digest();
      return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
    },
    createCustomer: async ({ name, email, phone }) =>
      (
        await call('POST', '/customers', withId, {
          name:
            name
              .replace(/[^\p{L}\p{N} .'-]/gu, ' ')
              .trim()
              .slice(0, 50) || 'Restaurant',
          email,
          contact: phone,
          // One who is there already is given back.
          fail_existing: '0',
        })
      ).id,
    createOrder: async ({ id, amountPaise, customerId, approval, notice }) =>
      (
        await call('POST', '/orders', withId, {
          amount: amountPaise,
          currency: 'INR',
          receipt: `f-${id}`,
          // The account may serve other products too. This tells our orders from theirs.
          notes: { app: 'flicker' },
          payment_capture: true,
          // Their example of an order that announces a charge names the approval alone.
          ...(customerId !== undefined && notice === undefined ? { customer_id: customerId } : {}),
          ...(approval !== undefined
            ? {
                method: approval.method,
                token: {
                  max_amount: approval.maxPaise,
                  // The service lists it as required. A card may end sooner, and then so does the approval.
                  expire_at: Math.floor(Date.now() / 1000) + APPROVAL_SECONDS,
                  // Another try after a failed one must be possible in the same month.
                  frequency: 'as_presented',
                },
              }
            : {}),
          ...(notice !== undefined
            ? {
                notification: {
                  token_id: notice.tokenId,
                  payment_after: Math.floor(notice.chargeAt.getTime() / 1000),
                },
              }
            : {}),
        })
      ).id,
    payments: async (orderId) =>
      (
        await call('GET', `/orders/${at(orderId)}/payments`, z.object({ items: z.array(payment) }))
      ).items.map((p) => ({
        id: p.id,
        status: p.status,
        amountPaise: p.amount,
        inRupees: p.currency === 'INR',
        tokenId: p.token_id ?? null,
        failure: codeText(p.error_reason) ?? codeText(p.error_code),
      })),
    async capture(paymentId, amountPaise) {
      await call('POST', `/payments/${at(paymentId)}/capture`, withId, {
        amount: amountPaise,
        currency: 'INR',
      });
    },
    async charge({ method, orderId, amountPaise, customerId, tokenId, email, phone }) {
      await call('POST', '/payments/create/recurring', z.unknown(), {
        email,
        contact: phone,
        ...(method === 'upi' ? { method } : {}),
        amount: amountPaise,
        currency: 'INR',
        order_id: orderId,
        customer_id: customerId,
        token: tokenId,
        recurring: true,
      });
    },
    async token(customerId, tokenId) {
      const t = await call('GET', `/customers/${at(customerId)}/tokens/${at(tokenId)}`, token);
      const status = STATES[t.recurring_details?.status ?? ''];
      if (status === undefined) throw new PayError('unknown', 'unreadable');
      return {
        status,
        last4: /^\d{4}$/.test(t.card?.last4 ?? '') ? (t.card?.last4 ?? null) : null,
        network: t.card?.network?.slice(0, 30) || null,
        failure: codeOf(t.recurring_details?.failure_reason),
      };
    },
    async endToken(method, customerId, tokenId) {
      const path = `/customers/${at(customerId)}/tokens/${at(tokenId)}`;
      // Deleting a UPI approval would leave it standing at the bank.
      if (method === 'upi') await call('PUT', `${path}/cancel`, z.unknown());
      else await call('DELETE', path, z.unknown());
    },
    refund: (paymentId, amountPaise, key) =>
      call(
        'POST',
        `/payments/${at(paymentId)}/refund`,
        refund,
        { amount: amountPaise, speed: 'normal', receipt: key },
        { 'X-Refund-Idempotency': key },
      ),
    readRefund: (paymentId, refundId) =>
      call('GET', `/payments/${at(paymentId)}/refunds/${at(refundId)}`, refund),
  };
}
