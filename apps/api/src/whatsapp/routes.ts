import { AppError, readJson, type StationEnv } from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { WhatsAppDesk } from './desk';
import { readMessage } from './messages';

/** Where Meta sends its messages. Signed, so without Origin and record id. */
export const WHATSAPP_MESSAGES = { method: 'POST', path: '/api/whatsapp/messages' } as const;
/** In the button of each message. Without a sign-in, and it tells nothing. */
export const MESSAGE_LINK = '/api/m/:link';

const digits = z.string().regex(/^\d{5,30}$/);
const chosen = z.strictObject({
  code: z.string().min(1).max(2000),
  businessId: digits,
  numberId: digits,
});
const CODE = '[0-9a-hjkmnp-tv-z]{16}';
const LINK = new RegExp(`^(${CODE})-(${CODE})$`);

/**
 * The address in a message leads here, because WhatsApp fills in only the end of an address and the
 * guest's page is behind a `#`. Mounted also without any account, so that old messages go on working.
 */
export function mountMessageLinks(app: Hono<StationEnv>): void {
  app.get(MESSAGE_LINK, (c) => {
    const [, place, guest] = LINK.exec(c.req.param('link')?.toLowerCase() ?? '') ?? [];
    if (place === undefined || guest === undefined) throw new AppError('NOT_FOUND');
    return c.redirect(`/#/d/follow-ups/you/${place}/${guest}`);
  });
}

export function mountWhatsApp(
  app: Hono<StationEnv>,
  {
    desk,
    staff,
    now = () => Date.now(),
  }: {
    readonly desk: WhatsAppDesk;
    readonly staff: Pick<StaffService, 'requireStaff'>;
    readonly now?: () => number;
  },
): void {
  const { meta } = desk;
  /** Only the owner by their own email sign-in: it is the restaurant's account, and its money. */
  function restaurantOf(c: Context<StationEnv>): string {
    const principal = getPrincipal(c);
    if (principal?.kind !== 'owner') throw new AppError('FORBIDDEN');
    return principal.tenantId;
  }
  const mine = staff.requireStaff('subscription.manage');

  /** What the page needs to open Meta's own form. Both ids are public. */
  app.get('/api/whatsapp/setup', mine, async (c) => {
    const { number, limit } = await desk.view(restaurantOf(c));
    const { appId, setupId, version } = meta;
    return c.json({ appId, setupId, version, phone: number?.phone ?? null, allowed: limit > 0 });
  });

  app.post('/api/whatsapp/connect', mine, async (c) => {
    const tenantId = restaurantOf(c);
    const input = await readJson(c, chosen);
    if ((await desk.view(tenantId)).limit === 0) throw new AppError('FORBIDDEN');
    await desk.connect(tenantId, input);
    return c.json({ ok: true });
  });

  app.get(WHATSAPP_MESSAGES.path, (c) => {
    const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = c.req.query();
    if (mode !== 'subscribe' || !meta.isOurCheck(token ?? '')) throw new AppError('FORBIDDEN');
    if (!/^[\w-]{1,200}$/.test(challenge ?? '')) throw new AppError('VALIDATION_FAILED');
    return c.text(challenge ?? '');
  });

  app.post(WHATSAPP_MESSAGES.path, async (c) => {
    const body = c.get('rawBody') ?? new Uint8Array();
    if (!meta.isFromMeta(body, c.req.header('x-hub-signature-256') ?? '')) {
      throw new AppError('FORBIDDEN');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(body));
    } catch {
      // One we cannot read is not worth sending again for a week.
      return c.json({ ok: true });
    }
    // All of it is kept before the answer. After a failure Meta sends the whole message again.
    await desk.heard(readMessage(parsed, new Date(now())));
    return c.json({ ok: true });
  });
}
