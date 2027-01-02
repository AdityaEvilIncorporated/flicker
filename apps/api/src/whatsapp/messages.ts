import type { Reply, Report } from '@flicker/dock-follow-ups';
import { z } from 'zod';

/** What one message from Meta says, in our words. */
export interface Heard {
  readonly reports: (Omit<Report, 'problem' | 'stopped'> & { readonly code?: number })[];
  readonly replies: Incoming[];
  /** Numbers of guests who switched our messages off in WhatsApp itself. */
  readonly stops: string[];
  /** Something about our account changed: a text was approved, the number was closed. */
  readonly changed: boolean;
}
export interface Incoming extends Reply {
  /** Which of our numbers it came to. After a change the old one is still heard. */
  readonly numberId: string;
  /** What the button that was tapped carries. */
  readonly button?: string | undefined;
}

// Read one by one and with care: what we do not know is left out, and never stops the rest.
const text = z.string().min(1).max(5000);
const providerId = z.string().min(1).max(200);
const many = z.array(z.unknown()).optional().catch(undefined);
const envelope = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      id: z.string().regex(/^\d{5,30}$/),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});
const value = z.object({
  metadata: z.object({ phone_number_id: z.string().regex(/^\d{5,30}$/) }),
  ...{ statuses: many, messages: many, user_preferences: many },
});
const status = z.object({
  id: providerId,
  status: z.enum(['delivered', 'read', 'failed']),
  timestamp: z.union([z.string(), z.number()]),
  biz_opaque_callback_data: z
    .string()
    .regex(/^[0-9a-f-]{36}:[0-9a-f-]{36}$/)
    .optional()
    .catch(undefined),
  errors: z
    .array(z.object({ code: z.number() }))
    .optional()
    .catch(undefined),
});
/** A button of ours, or a line of a list. */
const choice = z.object({ id: text, title: text.optional().catch(undefined) });
const incoming = z.object({
  id: providerId,
  from: z.string().optional(),
  timestamp: z.union([z.string(), z.number()]),
  type: z.string(),
  text: z.object({ body: text }).optional().catch(undefined),
  button: z.object({ text: text.optional(), payload: text.optional() }).optional().catch(undefined),
  interactive: z
    .object({ button_reply: choice.optional(), list_reply: choice.optional() })
    .optional()
    .catch(undefined),
  context: z.object({ id: providerId }).optional().catch(undefined),
});
const preference = z.object({
  wa_id: z.string(),
  category: z.literal('marketing_messages'),
  value: z.literal('stop'),
});
const CHANGES = new Set([
  ...['account_update', 'account_review_update', 'phone_number_name_update'],
  ...['message_template_status_update', 'template_category_update'],
]);

const phoneOf = (digits: string | undefined) =>
  digits !== undefined && /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : undefined;

/** A wrong or missing time becomes now: the message counts all the same. */
function timeOf(seconds: string | number, now: Date): Date {
  const at = new Date(Number(seconds) * 1000);
  const ok = at.getTime() > 1_500_000_000_000 && at.getTime() <= now.getTime() + 60_000;
  return ok ? at : now;
}
const readAll = <T>(items: unknown[] | undefined, shape: z.ZodType<T>): T[] =>
  (items ?? []).flatMap((item) => {
    const parsed = shape.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * Only what is about our own WhatsApp account. The app at Meta could be joined to another one, and
 * its guests are not ours to answer. Every number in our account is ours.
 */
export function readMessage(body: unknown, businessId: string, now: Date): Heard {
  const heard = { reports: [], replies: [], stops: [], changed: false } as {
    -readonly [K in keyof Heard]: Heard[K];
  };
  const parsed = envelope.safeParse(body);
  if (!parsed.success) return heard;
  for (const { id, changes } of parsed.data.entry) {
    if (id !== businessId) continue;
    for (const change of changes) {
      if (CHANGES.has(change.field)) heard.changed = true;
      if (change.field !== 'messages' && change.field !== 'user_preferences') continue;
      const found = value.safeParse(change.value);
      if (!found.success) continue;
      const numberId = found.data.metadata.phone_number_id;
      for (const one of readAll(found.data.statuses, status)) {
        const code = one.errors?.[0]?.code;
        heard.reports.push({
          ...{ providerId: one.id, state: one.status, at: timeOf(one.timestamp, now) },
          messageId: one.biz_opaque_callback_data,
          ...(one.status === 'failed' && code !== undefined ? { code } : {}),
        });
      }
      for (const one of readAll(found.data.messages, incoming)) {
        const phone = phoneOf(one.from);
        // WhatsApp can leave the number out for somebody who goes by a name. Without it we know nobody.
        if (phone === undefined) continue;
        const chosen = one.interactive?.button_reply ?? one.interactive?.list_reply;
        const tapped = one.button ?? chosen;
        heard.replies.push({
          ...{ numberId, providerId: one.id, phone, at: timeOf(one.timestamp, now) },
          answers: one.context?.id,
          kind: tapped !== undefined ? 'button' : one.type === 'text' ? 'text' : 'other',
          body: one.text?.body ?? one.button?.text ?? chosen?.title,
          button: one.button?.payload ?? chosen?.id,
        });
      }
      for (const one of readAll(found.data.user_preferences, preference)) {
        const phone = phoneOf(one.wa_id);
        if (phone !== undefined) heard.stops.push(phone);
      }
    }
  }
  return heard;
}
