import { control, type Tx } from '@flicker/db';
import { LEGAL_PAGES, type SitePage } from '@flicker/schemas';
import { asc, isNotNull } from 'drizzle-orm';

const v = control.siteVersions;
export type TextPage = (typeof LEGAL_PAGES)[number];
/** The version of each text that the owner said yes to last. */
export type AgreedVersions = Readonly<Record<TextPage, number | null>>;

export interface NewText {
  readonly page: TextPage;
  readonly number: number;
  /** The first day on which it counts, in India. */
  readonly startsOn: string;
  /** What changed, in plain words. */
  readonly what: string;
}

const isText = (page: SitePage): page is TextPage => LEGAL_PAGES.some((p) => p === page);

/**
 * What changed in the texts since this yes, oldest first. A version that only corrects the spelling
 * asks for nothing. Asked by the owner's app and by the job that sends the emails, so that both agree.
 */
export async function newTexts(tx: Tx, agreed: AgreedVersions): Promise<NewText[]> {
  const rows = await tx
    .select({ page: v.page, number: v.number, startsOn: v.asksFrom, what: v.whatChanged })
    .from(v)
    .where(isNotNull(v.asksFrom))
    .orderBy(asc(v.asksFrom), asc(v.page), asc(v.number));
  return rows.flatMap(({ page, number, startsOn, what }) =>
    isText(page) && startsOn !== null && what !== null && number > (agreed[page] ?? 0)
      ? [{ page, number, startsOn, what }]
      : [],
  );
}
