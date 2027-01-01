import { control, type Database } from '@flicker/db';
import { NAMED, recordId, SAID, typed } from '@flicker/schemas';
import {
  AppError,
  createRateLimiter,
  type RateLimitOptions,
  type StationEnv,
} from '@flicker/station';
import { and, asc, desc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { AdminAccess } from '../admin/access';

const { enquiries } = control;

/** Where the forms of the public site go. A page without scripts can send no record id. */
export const ENQUIRY_PATH = '/api/enquiries';
/** For each address. A whole office may share one. */
const PER_ADDRESS = 5;
/** From everyone together, so that many addresses cannot fill the database. */
const A_DAY = 300;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How long an answered message is kept. */
const KEEP_DAYS = 180;
const LIST_MAX = 200;

const optional = (max: number, lines = false) =>
  z
    .string()
    // A form sends two characters for each new line.
    .transform((text) => (text.trim() === '' ? null : text.replace(/\r\n/g, '\n')))
    .pipe(typed(max, SAID, lines).nullable())
    .default(null);

const form = z.strictObject({
  about: z.enum(['contact', 'demo', 'pricing', 'help']),
  name: typed(120, NAMED),
  /** A phone number or an email address. */
  reach: typed(200, NAMED)
    .refine((text) => /^[^\s@]+@[^\s@]+$/.test(text) || /^\+?[\d ()-]+$/.test(text))
    .refine((text) => text.includes('@') || text.replace(/\D/g, '').length >= 7),
  restaurant: optional(200),
  message: optional(2000, true),
  /** Hidden from people. Programs that fill in every box give themselves away. */
  website: z.string().max(2000).default(''),
});

export interface EnquiryOptions {
  readonly controlDb: Database;
  readonly now?: () => number;
  readonly addressLimit?: RateLimitOptions;
  readonly dayLimit?: RateLimitOptions;
}

/** `POST /api/enquiries`: a plain form, answered with the page to show next. Anyone may send one. */
export function mountEnquiries(app: Hono<StationEnv>, options: EnquiryOptions): void {
  const clock = options.now !== undefined ? { now: options.now } : {};
  const perAddress = createRateLimiter({
    limit: PER_ADDRESS,
    windowMs: HOUR_MS,
    ...clock,
    ...options.addressLimit,
    keyPrefix: 'enquiry',
  });
  const perDay = createRateLimiter({
    limit: A_DAY,
    windowMs: DAY_MS,
    ...clock,
    ...options.dayLimit,
    keyPrefix: 'enquiries',
    keyGenerator: () => 'all',
  });
  app.post(ENQUIRY_PATH, perAddress, async (c) => {
    if (!/^application\/x-www-form-urlencoded(;|$)/i.test(c.req.header('content-type') ?? '')) {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE');
    }
    const sent = new URLSearchParams(await c.req.text());
    const { website, ...words } = form.parse(Object.fromEntries(sent));
    // Answered like any other, so that the program learns nothing.
    if (website === '') {
      // Only what would be saved counts, so that junk cannot close the form for everyone.
      await perDay(c, async () => {});
      await options.controlDb.withoutTenant((tx) =>
        // By hand, because Drizzle names every column and this role may fill only these.
        tx.execute(
          sql`INSERT INTO enquiries (about, name, reach, restaurant, message)
              VALUES (${words.about}, ${words.name}, ${words.reach}, ${words.restaurant},
                      ${words.message})
              ON CONFLICT DO NOTHING`,
        ),
      );
    }
    return c.redirect('/message-sent', 303);
  });
}

/** `/api/admin/messages*`: what came in, for those who also decide on requests. */
export function mountEnquiryAdmin(
  app: Hono<StationEnv>,
  { read, change }: Pick<AdminAccess, 'read' | 'change'>,
  now: () => number,
): void {
  app.get('/api/admin/messages', async (c) =>
    c.json({
      messages: await read(c, 'approve', (tx) =>
        tx
          .select({
            id: enquiries.id,
            about: enquiries.about,
            name: enquiries.name,
            reach: enquiries.reach,
            restaurant: enquiries.restaurant,
            message: enquiries.message,
            createdAt: enquiries.createdAt,
            doneAt: enquiries.doneAt,
          })
          .from(enquiries)
          // What waits comes first, the oldest of it on top.
          .orderBy(
            asc(isNotNull(enquiries.doneAt)),
            asc(sql`CASE WHEN ${enquiries.doneAt} IS NULL THEN ${enquiries.createdAt} END`),
            desc(enquiries.doneAt),
          )
          .limit(LIST_MAX),
      ),
    }),
  );

  app.post('/api/admin/messages/:id/done', async (c) => {
    const id = recordId.parse(c.req.param('id'));
    return change(c, 'approve', async (tx, member) => {
      const at = new Date(now());
      const saved = await tx
        .update(enquiries)
        .set({ doneAt: at, doneBy: member.userId })
        .where(and(eq(enquiries.id, id), isNull(enquiries.doneAt)))
        .returning({ id: enquiries.id });
      if (saved.length === 0) throw new AppError('CHANGED_MEANWHILE');
      // Personal data is not kept longer than it is of use.
      await tx
        .delete(enquiries)
        .where(lt(enquiries.doneAt, new Date(at.getTime() - KEEP_DAYS * DAY_MS)));
      return { action: 'message.done', details: { message: id } };
    });
  });

  app.post('/api/admin/messages/:id/delete', async (c) => {
    const id = recordId.parse(c.req.param('id'));
    return change(c, 'approve', async (tx) => {
      const gone = await tx
        .delete(enquiries)
        .where(eq(enquiries.id, id))
        .returning({ id: enquiries.id });
      if (gone.length === 0) throw new AppError('NOT_FOUND');
      return { action: 'message.deleted', details: { message: id } };
    });
  });
}
