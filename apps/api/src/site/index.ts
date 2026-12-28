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

/** The newest published version of one site page, or `undefined` if none is published yet. */
export async function latestSiteVersion(controlDb: Database, page: SitePage) {
  const [found] = await controlDb.withoutTenant((tx) =>
    tx
      .select({ number: v.number, body: v.body, publishedAt: v.publishedAt })
      .from(v)
      .where(eq(v.page, page))
      .orderBy(desc(v.number))
      .limit(1),
  );
  return found;
}

/** `GET /api/site/:page`: the newest published legal page. Anyone may read it, signed in or not. */
export function mountSitePages(app: Hono<StationEnv>, controlDb: Database): void {
  app.get('/api/site/:page', async (c) => {
    const page = c.req.param('page') as LegalPage;
    if (!LEGAL_PAGES.includes(page)) throw new AppError('NOT_FOUND');
    const [found, business] = await Promise.all([
      latestSiteVersion(controlDb, page),
      latestSiteVersion(controlDb, 'business'),
    ]);
    const answer: PublicSitePage = {
      published: found
        ? {
            number: found.number,
            publishedAt: found.publishedAt.toISOString(),
            blocks: parseSiteText(found.body),
          }
        : null,
      business: business ? parseSiteText(business.body) : [],
    };
    return c.json(answer);
  });
}
