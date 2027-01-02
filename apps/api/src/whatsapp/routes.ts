import { AppError, type StationEnv } from '@flicker/station';
import type { Hono } from 'hono';
import type { WhatsAppDesk } from './desk';
import { readMessage } from './messages';

/** Where Meta sends its messages. Signed, so without Origin and record id. */
export const WHATSAPP_MESSAGES = { method: 'POST', path: '/api/whatsapp/messages' } as const;
/** In the button of each message. Without a sign-in, and it tells nothing. */
export const MESSAGE_LINK = '/api/m/:link';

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
    now = () => Date.now(),
  }: {
    readonly desk: WhatsAppDesk;
    readonly now?: () => number;
  },
): void {
  const { meta } = desk;
  app.get(WHATSAPP_MESSAGES.path, (c) => {
    const {
      'hub.mode': mode,
      'hub.verify_token': token,
      'hub.challenge': challenge,
    } = c.req.query();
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
    await desk.heard(readMessage(parsed, meta.businessId, new Date(now())));
    return c.json({ ok: true });
  });
}
