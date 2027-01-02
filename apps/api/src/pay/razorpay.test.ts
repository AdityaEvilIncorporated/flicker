import { createHmac } from 'node:crypto';
import { expect, test } from 'vitest';
import { createRazorpay, PayError } from './razorpay';

interface Asked {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly headers: Headers;
}
const WHO = { name: 'Asha', email: 'asha@example.com', phone: '+919000012345' };
const made = {
  keyId: 'rzp_test_example0000',
  keySecret: 'made-up',
  webhookSecret: 'made-up-too',
};

/** The client with a service that gives this answer to everything. */
function client(status: number, answer: unknown) {
  const asked: Asked[] = [];
  const service = createRazorpay({
    ...made,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.razorpay.com');
      asked.push({
        method: init?.method ?? 'GET',
        path: url.pathname.replace('/v1', ''),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: new Headers(init?.headers),
      });
      return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status });
    },
  });
  return { service, asked };
}
const errorOf = async (work: Promise<unknown>) => {
  const err = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof PayError)) throw new Error('No PayError');
  return err;
};

test('only whole settings, and the key says whether the money is real', () => {
  expect(createRazorpay(made).live).toBe(false);
  const liveKey = 'rzp_live_example0000'; // Made up. secret-check: allow
  expect(createRazorpay({ ...made, keyId: liveKey }).live).toBe(true);
  for (const wrong of [{ keyId: 'other' }, { keySecret: '' }, { webhookSecret: '' }]) {
    expect(() => createRazorpay({ ...made, ...wrong })).toThrow('Invalid payment settings');
  }
});

test('a message is believed only with the right signature over the very same bytes', () => {
  const service = createRazorpay(made);
  const body = new TextEncoder().encode('{"event":"order.paid"}');
  const sign = (secret: string) => createHmac('sha256', secret).update(body).digest('hex');
  expect(service.isFromService(body, sign(made.webhookSecret))).toBe(true);
  expect(service.isFromService(body, sign(made.keySecret))).toBe(false);
  expect(service.isFromService(body, '')).toBe(false);
  expect(service.isFromService(body, 'zz')).toBe(false);
  const other = new TextEncoder().encode('{"event":"order.paid" }');
  expect(service.isFromService(other, sign(made.webhookSecret))).toBe(false);
});

test('an order for an approval, and one with an announcement', async () => {
  const { service, asked } = client(200, { id: 'order_example01' });
  const inNineYears = Date.now() / 1000 + 9 * 365 * 24 * 60 * 60;
  await service.createOrder({
    id: 'a',
    amountPaise: 499_00,
    customerId: 'cust_example01',
    approval: { method: 'card', maxPaise: 700_00 },
  });
  await service.createOrder({
    id: 'b',
    amountPaise: 499_00,
    notice: { tokenId: 'token_example01', chargeAt: new Date(1_800_000_000_500) },
  });
  expect(asked[0]).toMatchObject({
    method: 'POST',
    path: '/orders',
    body: {
      amount: 499_00,
      currency: 'INR',
      receipt: 'f-a',
      notes: { app: 'flicker' },
      customer_id: 'cust_example01',
      method: 'card',
      token: { max_amount: 700_00, frequency: 'as_presented' },
    },
  });
  const { token } = asked[0]?.body as { token: { expire_at: number } };
  expect(Number.isInteger(token.expire_at)).toBe(true);
  expect(token.expire_at).toBeGreaterThan(inNineYears);
  expect(asked[1]?.body).toMatchObject({
    notification: { token_id: 'token_example01', payment_after: 1_800_000_000 },
  });
  expect(asked[0]?.headers.get('authorization')).toMatch(/^Basic /);
});

test('a charge has the phone number, and names UPI', async () => {
  const { service, asked } = client(200, { razorpay_payment_id: 'pay_example01' });
  const charge = {
    orderId: 'order_example01',
    amountPaise: 499_00,
    customerId: 'cust_example01',
    tokenId: 'token_example01',
    email: WHO.email,
    phone: WHO.phone,
  };
  await service.charge({ ...charge, method: 'card' });
  await service.charge({ ...charge, method: 'upi' });
  expect(asked[0]?.body).toMatchObject({
    contact: WHO.phone,
    recurring: true,
    token: 'token_example01',
  });
  expect(asked[0]?.body).not.toHaveProperty('method');
  expect(asked[1]?.body).toMatchObject({ method: 'upi' });
});

test('a card approval is deleted, a UPI approval is ended at the bank', async () => {
  const { service, asked } = client(200, {});
  await service.endToken('card', 'cust_example01', 'token_example01');
  await service.endToken('upi', 'cust_example01', 'token_example01');
  expect(asked.map((a) => `${a.method} ${a.path}`)).toEqual([
    'DELETE /customers/cust_example01/tokens/token_example01',
    'PUT /customers/cust_example01/tokens/token_example01/cancel',
  ]);
});

test.each([
  [null, 'waiting'],
  ['initiated', 'waiting'],
  ['confirmed', 'confirmed'],
  ['paused', 'paused'],
  ['cancellation_initiated', 'ending'],
  ['cancelled', 'cancelled'],
  ['expired', 'cancelled'],
  ['rejected', 'rejected'],
])('an approval that is %s there', async (status, expected) => {
  const { service } = client(200, {
    recurring_details: { status },
    card: { last4: '1111', network: 'Visa' },
  });
  expect(await service.token('cust_example01', 'token_example01')).toEqual({
    status: expected,
    last4: '1111',
    network: 'Visa',
    failure: null,
  });
});

test.each([
  ['Card not supported', 'card_not_supported'],
  ["Card doesn't support recurring payments.", 'card_doesn_t_support_recurring_payments'],
  ['Declined - card 4111 1111 1111 1234, code 51', 'declined_card_code_51'],
  ['A'.repeat(59) + ', and more', 'a'.repeat(59)],
  ['...', null],
  ['', null],
  [undefined, null],
])('why an approval was refused, %j, comes as a code', async (failure_reason, failure) => {
  const { service } = client(200, { recurring_details: { status: 'rejected', failure_reason } });
  const found = await service.token('cust_example01', 'token_example01');
  expect(found).toMatchObject({ status: 'rejected', failure });
  // What the database takes (step 0092).
  if (failure !== null) expect(found.failure).toMatch(/^[a-z0-9_]{1,60}$/);
});

test('an approval in a state we do not know is an error, not a guess', async () => {
  const { service } = client(200, { recurring_details: { status: 'something_new' } });
  const err = await errorOf(service.token('cust_example01', 'token_example01'));
  expect(err.kind).toBe('unknown');
});

test('a refund has a key, so that asking again sends nothing twice', async () => {
  const { service, asked } = client(200, { id: 'rfnd_example01', status: 'pending' });
  await service.refund('pay_example01', 499_00, 'the-key');
  expect(asked[0]?.headers.get('x-refund-idempotency')).toBe('the-key');
  expect(asked[0]?.body).toMatchObject({ amount: 499_00 });
});

test('a clear no is told apart from no answer, and its words are never kept', async () => {
  const words = 'card of Asha, asha@example.com';
  const no = (code: number) =>
    client(code, { error: { code: 'BAD_REQUEST_ERROR', reason: 'NA', description: words } });
  const refused = await errorOf(no(400).service.createCustomer(WHO));
  expect(refused).toMatchObject({ kind: 'refused', code: 'bad_request_error' });
  expect(JSON.stringify(refused) + refused.message).not.toContain('Asha');
  for (const status of [408, 409, 429, 500, 502]) {
    expect((await errorOf(no(status).service.createCustomer(WHO))).kind).toBe('unknown');
  }
  const strange = client(200, '<html>');
  expect((await errorOf(strange.service.createCustomer(WHO))).kind).toBe('unknown');
  const silent = createRazorpay({ ...made, fetch: () => Promise.reject(new Error(words)) });
  expect((await errorOf(silent.payments('order_example01'))).message).not.toContain('Asha');
});

test('payments in another currency are marked, and a strange reason is dropped', async () => {
  const { service } = client(200, {
    items: [
      { id: 'pay_1', status: 'captured', amount: 100, currency: 'USD', token_id: 'token_1' },
      {
        id: 'pay_2',
        status: 'failed',
        amount: 100,
        currency: 'INR',
        error_reason: 'Asha: <no>',
        error_code: 'BAD_REQUEST_ERROR',
      },
    ],
  });
  expect(await service.payments('order_example01')).toMatchObject([
    { inRupees: false, tokenId: 'token_1', failure: null },
    { inRupees: true, tokenId: null, failure: 'bad_request_error' },
  ]);
});
