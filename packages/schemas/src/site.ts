/**
 * The public site's legal pages and business details. They are stored as plain text and turned
 * into these blocks, so nothing typed can ever become markup. Headings start with `## `, list
 * lines with `- `, and web addresses and email addresses become links.
 */
export const LEGAL_PAGES = ['privacy', 'terms', 'refunds'] as const;
export type LegalPage = (typeof LEGAL_PAGES)[number];

export const SITE_PAGES = [...LEGAL_PAGES, 'business'] as const;
export type SitePage = (typeof SITE_PAGES)[number];

export const SITE_TEXT_MAX = 20_000;

export type Inline = string | { href: string; text: string };
export type Block =
  | { type: 'heading'; text: string }
  | { type: 'list'; items: Inline[][] }
  | { type: 'text'; parts: Inline[] };

// Lengths are capped, so that no text can make the search slow.
const LINK =
  /(https?:\/\/[^\s<>"'`]{1,500}|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8})/;

function inline(text: string): Inline[] {
  return text.split(LINK).flatMap((part, at): Inline[] => {
    if (at % 2 === 0) return part === '' ? [] : [part];
    if (!/^https?:/.test(part)) return [{ href: `mailto:${part}`, text: part }];
    // A full stop or bracket after an address belongs to the sentence.
    const address = part.replace(/[.,;:!?)\]]+$/, '');
    const rest = part.slice(address.length);
    return [{ href: address, text: address }, ...(rest === '' ? [] : [rest])];
  });
}

export function parseSiteText(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let items: Inline[][] = [];
  const close = () => {
    if (paragraph.length > 0) blocks.push({ type: 'text', parts: inline(paragraph.join(' ')) });
    if (items.length > 0) blocks.push({ type: 'list', items });
    paragraph = [];
    items = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const heading = /^##\s+(.+)$/.exec(line)?.[1];
    const item = /^-\s+(.+)$/.exec(line)?.[1];
    if (heading !== undefined) {
      close();
      blocks.push({ type: 'heading', text: heading });
    } else if (item !== undefined) {
      if (paragraph.length > 0) close();
      items.push(inline(item));
    } else if (line === '') {
      close();
    } else {
      if (items.length > 0) close();
      paragraph.push(line);
    }
  }
  close();
  return blocks;
}

/** What `GET /api/site/:page` answers. */
export interface PublicSitePage {
  published: { number: number; publishedAt: string; blocks: Block[] } | null;
  /** The business details, shown under each legal page once they are published. */
  business: Block[];
}
