import { control } from '@flicker/db';
import { SITE_PAGES, SITE_TEXT_MAX, type SitePage } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { and, desc, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AdminAccess } from './access';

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
});

function pageOf(c: Context<StationEnv>): SitePage {
  const page = c.req.param('page') as SitePage;
  if (!SITE_PAGES.includes(page)) throw new AppError('NOT_FOUND');
  return page;
}

const HISTORY_LIMIT = 100;

/** The public site's legal pages and business details. Every route is for a superadmin. */
export function mountSiteEditor(
  app: Hono<StationEnv>,
  { read, change }: Pick<AdminAccess, 'read' | 'change'>,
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
          .select({ number: v.number, publishedAt: v.publishedAt, by: control.authUsers.name })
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
        return { page, body: newest?.body ?? '', versions };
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
    const { body, seen } = await readJson(c, publish);
    return change(c, 'superadmin', async (tx, member) => {
      const [newest] = await tx
        .select({ number: v.number })
        .from(v)
        .where(eq(v.page, page))
        .orderBy(desc(v.number))
        .limit(1);
      if ((newest?.number ?? 0) !== seen) throw new AppError('CHANGED_MEANWHILE');
      await tx.insert(v).values({ page, number: seen + 1, body, publishedBy: member.userId });
      return { action: 'site.published', details: { page, version: seen + 1 } };
    });
  });
}
