import { phoneNumber, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { PayError, SIGNATURE } from './razorpay';
import type { PayDesk } from './service';

/** Where the payment service sends its messages. Signed, so without Origin and record id. */
export const PAY_MESSAGES = { method: 'POST', path: '/api/pay/messages' } as const;

const paise = z.int().min(100).max(10_000_000_000);
const once = z.strictObject({ paise });
const approval = z.strictObject({
  method: z.enum(['card', 'upi']),
  paise,
  maxPaise: paise,
  /** Asked for when we know none that the service takes. */
  phone: phoneNumber.optional(),
});

const id = z.string().max(60).optional().catch(undefined);
const entity = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object({ entity: z.object(shape) })
    .optional()
    .catch(undefined);
const message = z.object({
  payload: z.object({
    order: entity({ id }),
    payment: entity({ id, order_id: id, token_id: id }),
    refund: entity({ payment_id: id }),
    token: entity({ id }),
  }),
});

export interface PayOptions {
  readonly desk: PayDesk;
  readonly staff: Pick<StaffService, 'requireStaff'>;
}

/** `/api/pay*`: the owner's payments to us, and the messages of the payment service. */
export function mountPay(app: Hono<StationEnv>, { desk, staff }: PayOptions): void {
  /** Only the owner by their own email sign-in: a PIN on a till is no yes to a payment. */
  function restaurantOf(c: Context<StationEnv>): string {
    const principal = getPrincipal(c);
    if (principal?.kind !== 'owner') throw new AppError('FORBIDDEN');
    return principal.tenantId;
  }
  function newId(c: Context<StationEnv>): string {
    const found = c.get('recordId');
    if (found === undefined) throw new AppError('RECORD_ID_REQUIRED');
    return found;
  }
  /** The service's own words stay out of the answer. */
  async function asking<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (err) {
      if (err instanceof PayError) throw new AppError('SERVICE_UNAVAILABLE');
      throw err;
    }
  }
  const mine = staff.requireStaff('subscription.manage');

  app.get('/api/pay', mine, async (c) => c.json(await desk.view(restaurantOf(c))));

  app.post('/api/pay/once', mine, async (c) => {
    const tenantId = restaurantOf(c);
    const seen = await readJson(c, once);
    return c.json(await asking(desk.startOnce(tenantId, newId(c), seen.paise)));
  });

  app.post('/api/pay/autopay', mine, async (c) => {
    const tenantId = restaurantOf(c);
    const { method, ...seen } = await readJson(c, approval);
    return c.json(await asking(desk.startApproval(tenantId, newId(c), method, seen)));
  });

  app.post('/api/pay/autopay/stop', mine, async (c) => {
    await asking(desk.stopAutopay(restaurantOf(c)));
    return c.json({ ok: true });
  });

  app.post('/api/pay/orders/:id/check', mine, async (c) => {
    const tenantId = restaurantOf(c);
    const order = recordId.safeParse(c.req.param('id'));
    if (!order.success) throw new AppError('NOT_FOUND');
    return c.json(await desk.check(tenantId, order.data));
  });

  app.post(PAY_MESSAGES.path, async (c) => {
    const body = c.get('rawBody') ?? new Uint8Array();
    const signature = c.req.header('x-razorpay-signature') ?? '';
    if (!desk.service.isFromService(body, signature)) {
      // One word, so that a wrong secret can be told from a message of somebody else.
      const why = signature === '' ? 'missing' : !SIGNATURE.test(signature) ? 'malformed' : 'wrong';
      c.get('logger').warn('pay.message_refused', { eventType: why });
      throw new AppError('FORBIDDEN');
    }
    let parsed: z.infer<typeof message> | undefined;
    try {
      parsed = message.safeParse(JSON.parse(new TextDecoder().decode(body))).data;
    } catch {
      parsed = undefined;
    }
    // One we cannot read is not worth sending again for a day.
    const { order, payment, refund, token } = parsed?.payload ?? {};
    const about = await desk.heard({
      orderId: payment?.entity.order_id ?? order?.entity.id,
      paymentId: refund?.entity.payment_id ?? payment?.entity.id,
      tokenId: token?.entity.id,
    });
    // They wait five seconds for an answer, so the work comes after it.
    for (const tenantId of about) void desk.work(tenantId).catch(() => undefined);
    return c.json({ ok: true });
  });
}
