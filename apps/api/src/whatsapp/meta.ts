import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  AUTOMATIC_FOOTER,
  AUTOMATIC_LANGUAGE,
  AUTOMATIC_TEXTS,
  STOP_BUTTON,
  TEXT_KEYS,
  type AutomaticAnswer,
  type AutomaticMessage,
  type TextKey,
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
  readonly phone: string;
  readonly name: string | null;
  /** Ready for messages from a server. */
  readonly registered: boolean;
}
/** What we answer a guest who wrote. Each button comes back with its `id`. */
export interface Answer {
  readonly text: string;
  readonly buttons?: readonly { readonly id: string; readonly title: string }[];
  /** To choose one from. Instead of buttons, and with more room. */
  readonly list?: readonly { readonly id: string; readonly title: string }[];
}

/** Our one number at Meta. */
export interface MetaService {
  /** The WhatsApp account that holds our numbers. */
  readonly businessId: string;
  /** The number that messages go out from. Another one is only another setting. */
  readonly numberId: string;
  isFromMeta(body: Uint8Array, signature: string): boolean;
  /** Meta asks once whether the address is ours. */
  isOurCheck(token: string): boolean;
  number(): Promise<MetaNumber>;
  subscribe(): Promise<void>;
  register(pin: string): Promise<void>;
  texts(): Promise<Partial<Record<TextKey, TextState>>>;
  addText(key: TextKey): Promise<TextState>;
  /** `about` comes back with each report on it. */
  send(message: AutomaticMessage & { readonly about: string }): Promise<AutomaticAnswer>;
  /** Only within 24 hours after the guest wrote, and from the number they wrote to. Gives its id. */
  answer(from: string, phone: string, answer: Answer): Promise<string>;
}

const errorBody = z.object({ error: z.object({ code: z.number() }) });
const listOf = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const numberBody = z.object({
  display_phone_number: z.string().min(5).max(30),
  verified_name: z.string().max(200).nullish(),
  platform_type: z.string().optional(),
});
/** Meta wants to see what each place could hold. Made up. */
const EXAMPLES = ['Meera', 'Sample Cafe', '20% off', 'KQ7M3P', '15 January'];
const placesIn = (words: string) => words.match(/\{\{\d\}\}/g)?.length ?? 0;
const stateOf = (status: string): TextState =>
  status === 'APPROVED'
    ? 'approved'
    : ['PENDING', 'IN_APPEAL'].includes(status)
      ? 'waiting'
      : 'refused';

export function createMeta({
  businessId,
  numberId,
  token,
  appSecret,
  verifyToken,
  links,
  fetch: ask = fetch,
}: {
  /** Of the WhatsApp account that holds the number. */
  readonly businessId: string;
  readonly numberId: string;
  /** Of a system user, without an end. */
  readonly token: string;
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

  // With "Require app secret" at Meta, a token that somebody steals is of no use alone.
  const proof = createHmac('sha256', appSecret).update(token).digest('hex');

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    answer: z.ZodType<T>,
    { query = {}, body }: { query?: Record<string, string>; body?: object } = {},
  ): Promise<T> {
    const url = new URL(`${BASE}/${path}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    url.searchParams.set('appsecret_proof', proof);
    let status: number;
    let found: unknown;
    try {
      const res = await ask(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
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
    businessId,
    numberId,
    isFromMeta(body, signature) {
      const expected = `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
      return sameText(signature, expected);
    },
    isOurCheck: (token) => sameText(token, verifyToken),

    async number() {
      const fields = 'display_phone_number,verified_name,platform_type';
      const found = await call('GET', numberId, numberBody, { query: { fields } });
      return {
        phone: found.display_phone_number,
        name: found.verified_name?.trim() || null,
        registered: found.platform_type === 'CLOUD_API',
      };
    },
    async subscribe() {
      await call('POST', `${businessId}/subscribed_apps`, done);
    },
    async register(pin) {
      const body = { messaging_product: 'whatsapp', pin };
      await call('POST', `${numberId}/register`, done, { body });
    },
    async texts() {
      const item = z.object({ name: z.string(), language: z.string(), status: z.string() });
      const found: Partial<Record<TextKey, TextState>> = {};
      await Promise.all(
        TEXT_KEYS.map(async (key) => {
          const { name } = AUTOMATIC_TEXTS[key];
          const { data } = await call('GET', `${businessId}/message_templates`, listOf(item), {
            query: { name, fields: 'name,language,status', limit: '100' },
          });
          // Meta also finds names that only contain this one.
          const one = data.find((d) => d.name === name && d.language === AUTOMATIC_LANGUAGE);
          if (one !== undefined) found[key] = stateOf(one.status);
        }),
      );
      return found;
    },
    async addText(key) {
      const { name, words, button } = AUTOMATIC_TEXTS[key];
      const link = `${links}/api/m/`;
      const example = `${'0'.repeat(16)}-${'0'.repeat(16)}`;
      const answer = z.object({ id: z.string(), status: z.string() });
      const { status } = await call('POST', `${businessId}/message_templates`, answer, {
        body: {
          ...{ name, language: AUTOMATIC_LANGUAGE, category: 'MARKETING' },
          components: [
            {
              type: 'BODY',
              text: words,
              example: { body_text: [EXAMPLES.slice(0, placesIn(words))] },
            },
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
    async send({ id, to, text: key, fills, page, about }) {
      const text = (value: string) => ({ type: 'text', text: value });
      const answer = z.object({
        messages: z.array(z.object({ id: z.string().min(1).max(200) })).min(1),
      });
      try {
        const { messages } = await call('POST', `${numberId}/messages`, answer, {
          body: {
            ...{ messaging_product: 'whatsapp', recipient_type: 'individual', type: 'template' },
            to: to.replace(/\D/g, ''),
            biz_opaque_callback_data: about,
            template: {
              name: AUTOMATIC_TEXTS[key].name,
              language: { code: AUTOMATIC_LANGUAGE },
              components: [
                { type: 'body', parameters: fills.map(text) },
                { type: 'button', sub_type: 'url', index: '0', parameters: [text(page)] },
                {
                  ...{ type: 'button', sub_type: 'quick_reply', index: '1' },
                  parameters: [{ type: 'payload', payload: `stop:${id}` }],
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
    async answer(from, phone, { text, buttons = [], list = [] }) {
      const answer = z.object({
        messages: z.array(z.object({ id: z.string().min(1).max(200) })).min(1),
      });
      const reply = buttons.map(({ id, title }) => ({
        type: 'reply',
        // Meta allows 20 letters on a button.
        reply: { id, title: title.length > 20 ? `${title.slice(0, 19).trim()}…` : title },
      }));
      const { messages } = await call('POST', `${from}/messages`, answer, {
        body: {
          ...{ messaging_product: 'whatsapp', recipient_type: 'individual' },
          to: phone.replace(/\D/g, ''),
          ...(list.length > 0
            ? {
                type: 'interactive',
                interactive: {
                  ...{ type: 'list', body: { text } },
                  // Meta allows ten lines of 24 letters.
                  action: { button: 'Choose', sections: [{ rows: list.slice(0, 10) }] },
                },
              }
            : reply.length === 0
              ? { type: 'text', text: { preview_url: false, body: text } }
              : {
                  type: 'interactive',
                  interactive: { type: 'button', body: { text }, action: { buttons: reply } },
                }),
        },
      });
      return messages[0]?.id ?? '';
    },
  };
}
