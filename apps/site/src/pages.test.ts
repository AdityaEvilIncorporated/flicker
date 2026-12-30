import { describe, expect, it } from 'vitest';
import { PAGES, readSettings, renderPage, siteFiles } from './render';

const bare = readSettings({});
const set = readSettings({
  SITE_NAME: 'Example Name',
  SITE_URL: 'https://site.example.test/',
  SITE_APP_URL: 'https://app.example.test',
  SITE_EMAIL: 'hello@example.test',
  SITE_PHONE: '+91 00000 00000',
});

const render = (path: string, settings = bare) => {
  const page = PAGES.find((p) => p.path === path);
  if (!page) throw new Error(`No page at ${path}`);
  return renderPage(page, settings, '/assets/main.css');
};

describe('public site pages', () => {
  it('has a page for every screen', () => {
    expect(PAGES.map((p) => p.file).sort()).toEqual(
      [
        '404',
        'about',
        'contact',
        'demo',
        'features',
        'help',
        'index',
        'maintenance',
        'pricing',
        'privacy',
        'refunds',
        'terms',
      ].map((name) => `${name}.html`),
    );
  });

  it.each(PAGES.map((p) => p.path))('%s sends no script and has one heading', (path) => {
    const html = render(path, set);
    expect(html).not.toContain('<script');
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it.each(PAGES.map((p) => p.path))('%s links only to pages that exist', (path) => {
    const known = new Set(PAGES.map((p) => p.path));
    const links = [...render(path).matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map((m) => m[1]);
    expect(links.filter((href) => !known.has(href ?? ''))).toEqual([]);
  });

  it.each(['/demo', '/contact', '/pricing'])('%s form is switched off', (path) => {
    const html = render(path);
    expect(html).toContain('This form is not connected yet');
    expect(html).toMatch(/<fieldset disabled/);
    expect(html).not.toMatch(/<form[^>]*(action|method)=/);
  });

  it('offers a phone number, or says it is closed, when there is no email', () => {
    expect(render('/demo')).toContain('Demo bookings are not open yet');
    const html = render('/demo', readSettings({ SITE_PHONE: '+91 00000 00000' }));
    expect(html).toContain('href="tel:+910000000000"');
    expect(html).not.toContain('not open yet');
  });

  it.each(['/privacy', '/terms', '/refunds'])('%s says plainly it is not written', (path) => {
    const html = render(path);
    // The Pages Function and the release check both look for exactly this.
    expect(html).toContain(`<article data-legal="${path.slice(1)}" data-published="no">`);
    expect(html).toContain('This has not been written yet.');
  });

  it('takes the name and addresses from the build settings', () => {
    const html = render('/contact', set);
    expect(html).toContain('Contact · Example Name');
    expect(html).toContain('mailto:hello@example.test');
    expect(html).toContain('href="https://app.example.test"');
    expect(html).toContain('https://site.example.test/contact');
  });

  it('shows no contact details or address it was not given', () => {
    const html = render('/contact');
    expect(html).toContain('Not published yet');
    expect(html).not.toMatch(/mailto:|tel:|rel="canonical"|Log in/);
    expect(siteFiles(bare)).toEqual({});
  });

  it('says that diners order from the restaurant', () => {
    expect(render('/features')).toContain(
      'Your diners order from you on their own phone and call your waiter.',
    );
  });

  it('lists only public pages in the sitemap', () => {
    const map = siteFiles(set)['sitemap.xml'];
    expect(map).toContain('<loc>https://site.example.test/features</loc>');
    expect(map).not.toMatch(/maintenance|404/);
  });
});
