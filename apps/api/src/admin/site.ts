import { control, type Tx } from '@flicker/db';
import { LEGAL_PAGES, SITE_PAGES, SITE_TEXT_MAX, type SitePage } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AdminAccess } from './access';
import { addDays, dayInIndia } from './billing';

const v = control.siteVersions;

const publish = z.strictObject({
  body: z
    .string()
    .max(SITE_TEXT_MAX)
    .transform((text) => text.replace(/\r\n?/g, '\n').trim())
    // The database takes no null character.
    .refine((text) => text !== '' && !text.includes('\0')),
  /** The newest version the person saw, 0 for none, so nobody replaces text they have not seen. */
  seen: z.int().min(0),
  /**
   * For a new version of a legal page: from which day every owner must have agreed to it, and what
   * changed. Null: only the spelling was corrected, so nobody is asked.
   */
  change: z
    .strictObject({ startsOn: z.iso.date(), what: z.string().trim().min(1).max(1000) })
    .nullable()
    .optional(),
});

/** Owners hear of new terms at least this long before they start. The database checks it too. */
export const NOTICE_DAYS = 30;

function pageOf(c: Context<StationEnv>): SitePage {
  const page = c.req.param('page') as SitePage;
  if (!SITE_PAGES.includes(page)) throw new AppError('NOT_FOUND');
  return page;
}

const HISTORY_LIMIT = 100;

const AGREED = {
  terms: control.tenantAgreements.termsVersion,
  privacy: control.tenantAgreements.privacyVersion,
  refunds: control.tenantAgreements.refundsVersion,
} as const;

/** Open restaurants whose last yes was to a version before the newest one that asks for a yes. */
async function notAgreed(tx: Tx, page: SitePage) {
  if (page === 'business') return [];
  const [asking] = await tx
    .select({ number: v.number })
    .from(v)
    .where(and(eq(v.page, page), isNotNull(v.asksFrom)))
    .orderBy(desc(v.number))
    .limit(1);
  if (asking === undefined) return [];
  const a = control.tenantAgreements;
  const last = tx
    .selectDistinctOn([a.tenantId], {
      tenantId: a.tenantId,
      number: sql<number>`${AGREED[page]}`.as('number'),
    })
    .from(a)
    .orderBy(a.tenantId, desc(a.createdAt), desc(a.id))
    .as('last');
  const t = control.tenants;
  return tx
    .select({ id: t.id, name: t.name })
    .from(t)
    .innerJoin(last, eq(last.tenantId, t.id))
    .where(and(eq(t.status, 'active'), sql`coalesce(${last.number}, 0) < ${asking.number}`))
    .orderBy(asc(t.name), asc(t.id));
}

/** The public site's legal pages and business details. Every route is for a superadmin. */
export function mountSiteEditor(
  app: Hono<StationEnv>,
  { read, change }: Pick<AdminAccess, 'read' | 'change'>,
  now: () => number = Date.now,
): void {
  app.get('/api/admin/site', async (c) =>
    c.json(
      await read(c, 'superadmin', async (tx) => {
        const rows = await tx
          .selectDistinctOn([v.page], { page: v.page, publishedAt: v.publishedAt })
          .from(v)
          .orderBy(v.page, desc(v.number));
        return {
          pages: SITE_PAGES.map((page) => ({
            page,
            publishedAt: rows.find((r) => r.page === page)?.publishedAt ?? null,
          })),
        };
      }),
    ),
  );

  /** The newest text, and who published each version when. */
  app.get('/api/admin/site/:page', async (c) => {
    const page = pageOf(c);
    return c.json(
      await read(c, 'superadmin', async (tx) => {
        const versions = await tx
          .select({
            number: v.number,
            publishedAt: v.publishedAt,
            by: control.authUsers.name,
            startsOn: v.asksFrom,
          })
          .from(v)
          .leftJoin(control.authUsers, eq(control.authUsers.id, v.publishedBy))
          .where(eq(v.page, page))
          .orderBy(desc(v.number))
          .limit(HISTORY_LIMIT);
        const [newest] = await tx
          .select({ body: v.body })
          .from(v)
          .where(eq(v.page, page))
          .orderBy(desc(v.number))
          .limit(1);
        return { page, body: newest?.body ?? '', versions, notAgreed: await notAgreed(tx, page) };
      }),
    );
  });

  app.get('/api/admin/site/:page/:number', async (c) => {
    const page = pageOf(c);
    const number = z.coerce.number().int().min(1).max(1_000_000).safeParse(c.req.param('number'));
    if (!number.success) throw new AppError('NOT_FOUND');
    return c.json(
      await read(c, 'superadmin', async (tx) => {
        const [found] = await tx
          .select({ body: v.body })
          .from(v)
          .where(and(eq(v.page, page), eq(v.number, number.data)));
        if (found === undefined) throw new AppError('NOT_FOUND');
        return found;
      }),
    );
  });

  /** An old version is published again by sending its text: it becomes a new version. */
  app.post('/api/admin/site/:page', async (c) => {
    const page = pageOf(c);
    const { body, seen, change: asks } = await readJson(c, publish);
    const isNewLegalText = seen > 0 && LEGAL_PAGES.some((p) => p === page);
    // Whether owners are asked again is never left open.
    if (isNewLegalText ? asks === undefined : asks != null) {
      throw new AppError('VALIDATION_FAILED');
    }
    if (asks && asks.startsOn < addDays(dayInIndia(now()), NOTICE_DAYS)) {
      throw new AppError('VALIDATION_FAILED');
    }
    return change(c, 'superadmin', async (tx, member) => {
      const [newest] = await tx
        .select({ number: v.number })
        .from(v)
        .where(eq(v.page, page))
        .orderBy(desc(v.number))
        .limit(1);
      if ((newest?.number ?? 0) !== seen) throw new AppError('CHANGED_MEANWHILE');
      await tx.insert(v).values({
        page,
        number: seen + 1,
        body,
        publishedBy: member.userId,
        ...(asks ? { asksFrom: asks.startsOn, whatChanged: asks.what } : {}),
      });
      return { action: 'site.published', details: { page, version: seen + 1 } };
    });
  });
}
