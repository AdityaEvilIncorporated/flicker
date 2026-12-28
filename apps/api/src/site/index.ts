import { control, type Database } from '@flicker/db';
import {
  LEGAL_PAGES,
  parseSiteText,
  type LegalPage,
  type PublicSitePage,
  type SitePage,
} from '@flicker/schemas';
import { AppError, type StationEnv } from '@flicker/station';
import { desc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';

const v = control.siteVersions;

/** `GET /api/site/:page`: the newest published legal page. Anyone may read it, signed in or not. */
export function mountSitePages(app: Hono<StationEnv>, controlDb: Database): void {
  const newest = async (page: SitePage) => {
    const [found] = await controlDb.withoutTenant((tx) =>
      tx
        .select({ body: v.body, publishedAt: v.publishedAt })
        .from(v)
        .where(eq(v.page, page))
        .orderBy(desc(v.number))
        .limit(1),
    );
    return found;
  };

  app.get('/api/site/:page', async (c) => {
    const page = c.req.param('page') as LegalPage;
    if (!LEGAL_PAGES.includes(page)) throw new AppError('NOT_FOUND');
    const [found, business] = await Promise.all([newest(page), newest('business')]);
    const answer: PublicSitePage = {
      published: found
        ? { publishedAt: found.publishedAt.toISOString(), blocks: parseSiteText(found.body) }
        : null,
      business: business ? parseSiteText(business.body) : [],
    };
    return c.json(answer);
  });
}
