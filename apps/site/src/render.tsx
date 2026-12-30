import { renderToStaticMarkup } from 'react-dom/server';
import { MARK_ICON } from './drawing';
import { Layout } from './Layout';
import { PAGES, type Page } from './pages';
import { readSettings, type Settings } from './settings';

export { PAGES, readSettings };

export function renderPage(page: Page, settings: Settings, stylesheet: string): string {
  const title = page.title(settings.name);
  const Body = page.body;
  const html = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={page.description} />
        {page.hidden && <meta name="robots" content="noindex" />}
        {!page.hidden && settings.url && <link rel="canonical" href={settings.url + page.path} />}
        <link rel="icon" href={MARK_ICON} />
        <link rel="stylesheet" href={stylesheet} />
      </head>
      <body>
        <Layout settings={settings} path={page.path} narrow={!page.wide}>
          <Body {...settings} />
        </Layout>
      </body>
    </html>,
  );
  return `<!doctype html>${html}`;
}

/** Empty when the site's address is not set, because a sitemap needs full addresses. */
export function siteFiles(settings: Settings): Record<string, string> {
  if (!settings.url) return {};
  const urls = PAGES.filter((p) => !p.hidden)
    .map((p) => `<url><loc>${settings.url}${p.path}</loc></url>`)
    .join('');
  return {
    'sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`,
    'robots.txt': `User-agent: *\nAllow: /\nSitemap: ${settings.url}/sitemap.xml\n`,
  };
}
