import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  AUTOMATIC_FOOTER,
  AUTOMATIC_LANGUAGE,
  AUTOMATIC_TEXTS,
  KINDS,
  STOP_BUTTON,
  type AutomaticAnswer,
  type AutomaticMessage,
  type Kind,
} from '@flicker/dock-follow-ups';
import { z } from 'zod';

/**
 * Meta's Graph API, as far as we use it. Written from Meta's documentation of January 2027
 * (docs/WHATSAPP.md lists the pages) and never run against the real service.
 */
const VERSION = 'v26.0';
const BASE = `https://graph.facebook.com/${VERSION}`;
const TIMEOUT_MS = 15_000;

/** What is wrong, in our words. Meta's own are never kept: they can hold numbers and names. */
export class MetaError extends Error {
  constructor(
    readonly about: 'account' | 'text' | 'guest' | 'unknown',
    readonly problem: string,
  ) {
    super(`WhatsApp: ${about} ${problem}`);
    this.name = 'MetaError';
  }
}

const ACCOUNT: Readonly<Record<number, string>> = {
  0: 'access',
  3: 'access',
  4: 'busy',
  10: 'access',
  190: 'access',
  368: 'blocked',
  80007: 'busy',
  130429: 'busy',
  130497: 'blocked',
  131005: 'access',
  131031: 'blocked',
  131037: 'name',
  131042: 'payment',
  131045: 'number',
  131048: 'busy',
  131057: 'blocked',
  131063: 'blocked',
  131064: 'blocked',
  133010: 'number',
  2494100: 'number',
};
const TEXT = new Set([132000, 132001, 132005, 132007, 132012, 132015, 132016]);
/** The guest switched off a business's offers in WhatsApp itself. */
export const GUEST_STOPPED = 131050;

/** What an error code of Meta's is about. One that we do not know is never tried again. */
export function aboutCode(code: number): { about: MetaError['about']; problem: string } {
  const account = ACCOUNT[code] ?? (code >= 200 && code <= 299 ? 'access' : undefined);
  if (account !== undefined) return { about: 'account', problem: account };
  const problem = `meta_${Math.trunc(Math.abs(code))}`;
  return { about: TEXT.has(code) ? 'text' : 'guest', problem };
}

export type TextState = 'waiting' | 'approved' | 'refused';
export interface MetaNumber {
  readonly id: string;
  readonly phone: string;
  readonly name: string | null;
  /** Also used in the WhatsApp Business app on the restaurant's phone. */
  readonly inApp: boolean;
  /** Ready for messages from a server. */
  readonly registered: boolean;
}

export interface MetaService {
  /** Public: the page where an owner connects needs them. */
  readonly appId: string;
  readonly setupId: string;
  readonly version: string;
  isFromMeta(body: Uint8Array, signature: string): boolean;
  /** Meta asks once whether the address is ours. */
  isOurCheck(token: string): boolean;
  /** What the owner's page got, for a token to this restaurant's account only. */
  exchange(code: string): Promise<string>;
  numbers(businessId: string, token: string): Promise<MetaNumber[]>;
  subscribe(businessId: string, token: string): Promise<void>;
  unsubscribe(businessId: string, token: string): Promise<void>;
  register(numberId: string, pin: string, token: string): Promise<void>;
  texts(businessId: string, token: string): Promise<Partial<Record<Kind, TextState>>>;
  addText(businessId: string, kind: Kind, token: string): Promise<TextState>;
  send(numberId: string, token: string, message: AutomaticMessage): Promise<AutomaticAnswer>;
}

const errorBody = z.object({ error: z.object({ code: z.number() }) });
const listOf = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const numberBody = z.object({
  id: z.string(),
  display_phone_number: z.string().min(5).max(30),
  verified_name: z.string().max(200).nullish(),
  platform_type: z.string().optional(),
  is_on_biz_app: z.boolean().optional(),
});
const stateOf = (status: string): TextState =>
  status === 'APPROVED'
    ? 'approved'
    : ['PENDING', 'IN_APPEAL'].includes(status)
      ? 'waiting'
      : 'refused';

export function createMeta({
  appId,
  setupId,
  appSecret,
  verifyToken,
  links,
  fetch: ask = fetch,
}: {
  readonly appId: string;
  /** The id of the "Facebook Login for Business" configuration. */
  readonly setupId: string;
  readonly appSecret: string;
  readonly verifyToken: string;
  /** The diner app's address, where the button in a message leads. */
  readonly links: string;
  readonly fetch?: typeof fetch;
}): MetaService {
  const sameText = (a: string, b: string) => {
    const [x, y] = [a, b].map((v) => createHmac('sha256', appSecret).update(v).digest());
    return x !== undefined && y !== undefined && timingSafeEqual(x, y);
  };

  async function call<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    answer: z.ZodType<T>,
    { token, query = {}, body }: { token?: string; query?: Record<string, string>; body?: object },
  ): Promise<T> {
    const url = new URL(`${BASE}/${path}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    if (token !== undefined) {
      // A token that somebody steals is of no use without our secret.
      const proof = createHmac('sha256', appSecret).update(token).digest('hex');
      url.searchParams.set('appsecret_proof', proof);
    }
    let status: number;
    let found: unknown;
    try {
      const res = await ask(url, {
        method,
        headers: {
          ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      found = await res.json().catch(() => undefined);
    } catch {
      throw new MetaError('unknown', 'no_answer');
    }
    const refused = errorBody.safeParse(found);
    if (refused.success && status >= 400 && status < 500) {
      const { about, problem } = aboutCode(refused.data.error.code);
      throw new MetaError(about, problem);
    }
    if (status < 200 || status >= 300) throw new MetaError('unknown', `http_${status}`);
    const parsed = answer.safeParse(found);
    if (!parsed.success) throw new MetaError('unknown', 'not_understood');
    return parsed.data;
  }
  const done = z.object({ success: z.literal(true) });

  return {
    ...{ appId, setupId, version: VERSION },
    isFromMeta(body, signature) {
      const expected = `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
      return sameText(signature, expected);
    },
    isOurCheck: (token) => sameText(token, verifyToken),

    async exchange(code) {
      const query = { client_id: appId, client_secret: appSecret, code };
      const answer = z.object({ access_token: z.string().min(1).max(2000) });
      return (await call('GET', 'oauth/access_token', answer, { query })).access_token;
    },
    async numbers(businessId, token) {
      const fields = 'id,display_phone_number,verified_name,platform_type,is_on_biz_app';
      const { data } = await call('GET', `${businessId}/phone_numbers`, listOf(numberBody), {
        token,
        query: { fields, limit: '100' },
      });
      return data.map((n) => ({
        id: n.id,
        phone: n.display_phone_number,
        name: n.verified_name?.trim() || null,
        inApp: n.is_on_biz_app === true,
        registered: n.platform_type === 'CLOUD_API',
      }));
    },
    async subscribe(businessId, token) {
      await call('POST', `${businessId}/subscribed_apps`, done, { token });
    },
    async unsubscribe(businessId, token) {
      await call('DELETE', `${businessId}/subscribed_apps`, done, { token });
    },
    async register(numberId, pin, token) {
      const body = { messaging_product: 'whatsapp', pin };
      await call('POST', `${numberId}/register`, done, { token, body });
    },
    async texts(businessId, token) {
      const item = z.object({ name: z.string(), language: z.string(), status: z.string() });
      const found: Partial<Record<Kind, TextState>> = {};
      // One by one: a restaurant can have hundreds of its own.
      await Promise.all(
        KINDS.map(async (kind) => {
          const { name } = AUTOMATIC_TEXTS[kind];
          const { data } = await call('GET', `${businessId}/message_templates`, listOf(item), {
            token,
            query: { name, fields: 'name,language,status', limit: '100' },
          });
          // Meta also finds names that only contain this one.
          const one = data.find((d) => d.name === name && d.language === AUTOMATIC_LANGUAGE);
          if (one !== undefined) found[kind] = stateOf(one.status);
        }),
      );
      return found;
    },
    async addText(businessId, kind, token) {
      const { name, words, button } = AUTOMATIC_TEXTS[kind];
      const link = `${links}/api/m/`;
      const example = `${'0'.repeat(16)}-${'0'.repeat(16)}`;
      const answer = z.object({ id: z.string(), status: z.string() });
      const { status } = await call('POST', `${businessId}/message_templates`, answer, {
        token,
        body: {
          ...{ name, language: AUTOMATIC_LANGUAGE, category: 'MARKETING' },
          components: [
            { type: 'BODY', text: words, example: { body_text: [['Meera', 'Sample Cafe']] } },
            { type: 'FOOTER', text: AUTOMATIC_FOOTER },
            {
              type: 'BUTTONS',
              buttons: [
                { type: 'URL', text: button, url: `${link}{{1}}`, example: [link + example] },
                { type: 'QUICK_REPLY', text: STOP_BUTTON },
              ],
            },
          ],
        },
      });
      return stateOf(status);
    },
    async send(numberId, token, { id, to, kind, guest, restaurant, page }) {
      const text = (value: string) => ({ type: 'text', text: value });
      const answer = z.object({
        messages: z.array(z.object({ id: z.string().min(1).max(200) })).min(1),
      });
      try {
        const { messages } = await call('POST', `${numberId}/messages`, answer, {
          token,
          body: {
            ...{ messaging_product: 'whatsapp', recipient_type: 'individual', type: 'template' },
            to: to.replace(/\D/g, ''),
            // Comes back with each report about it.
            biz_opaque_callback_data: id,
            template: {
              name: AUTOMATIC_TEXTS[kind].name,
              language: { code: AUTOMATIC_LANGUAGE },
              components: [
                { type: 'body', parameters: [text(guest), text(restaurant)] },
                { type: 'button', sub_type: 'url', index: '0', parameters: [text(page)] },
                {
                  ...{ type: 'button', sub_type: 'quick_reply', index: '1' },
                  parameters: [{ type: 'payload', payload: 'stop' }],
                },
              ],
            },
          },
        });
        return { ok: true, id: messages[0]?.id ?? '' };
      } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        return { ok: false, problem: err.problem, about: err.about };
      }
    },
  };
}
