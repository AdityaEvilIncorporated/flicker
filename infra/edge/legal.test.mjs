import { describe, expect, it } from 'vitest';
import { legalPage } from './legal.mjs';

const BUILT =
  '<h1>Privacy policy</h1><article data-legal="privacy" data-published="no"><p>This has not been written yet.</p></article>';

const text = (words) => ({ type: 'text', parts: [words] });
const published = (words, business = [], number = 3) => ({
  published: { number, publishedAt: '2026-12-31T20:00:00.000Z', blocks: [text(words)] },
  business,
});

/** A site with its built page, its store, and a pretend server. */
function site(server, kept = new Map()) {
  const writes = [];
  const env = {
    ASSETS: { fetch: async () => new Response(BUILT) },
    API: { fetch: async (request) => server(request) },
    LEGAL: {
      get: async (key) => kept.get(key) ?? null,
      put: async (key, value) => {
        writes.push(key);
        kept.set(key, value);
      },
    },
  };
  const visit = async (method = 'GET') => {
    const waiting = [];
    const request = new Request('https://site.example.test/privacy', {
      method,
      headers: { 'cf-connecting-ip': '203.0.113.7', cookie: 'a=1' },
    });
    const response = await legalPage('privacy', { 'X-Frame-Options': 'DENY' })({
      request,
      env,
      waitUntil: (p) => waiting.push(p),
    });
    await Promise.all(waiting);
    return { response, html: await response.text() };
  };
  return { visit, writes, env };
}

const down = () => {
  throw new Error('tunnel down');
};

describe('legal pages on the site', () => {
  it('shows the published text with its date in India, and the security headers', async () => {
    let asked;
    const { visit } = site((request) => {
      asked = request;
      return Response.json(published('Made-up words', [text('Made-up Foods')], 3));
    });
    const { response, html } = await visit();
    expect(response.status).toBe(200);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(html).toContain('data-published="yes"');
    expect(html).toContain('data-version="3"');
    expect(html).toContain('data-business="yes"');
    expect(html).toContain('Last updated 1 January 2027');
    expect(html).toContain('<p>Made-up words</p><h2>Business details</h2><p>Made-up Foods</p>');
    expect(html).not.toContain('not been written');
    expect(new URL(asked.url).pathname).toBe('/api/site/privacy');
    expect([...asked.headers.keys()]).toEqual(['cf-connecting-ip']);
  });

  it('marks when business details have not been published yet', async () => {
    const { visit } = site(() => Response.json(published('Made-up words')));
    const { html } = await visit();
    expect(html).toContain('data-business="no"');
  });

  it('never lets typed words become markup or a script', async () => {
    const nasty = '<script>alert(1)</script> $& <img src=x onerror=alert(1)>';
    const { visit } = site(() =>
      Response.json({
        published: {
          number: 1,
          publishedAt: '2026-12-31T20:00:00.000Z',
          blocks: [
            { type: 'heading', text: nasty },
            { type: 'list', items: [[nasty]] },
            {
              type: 'text',
              parts: [
                { href: 'javascript:alert(1)', text: 'click' },
                { href: 'https://a.test/"onmouseover="alert(1)', text: nasty },
              ],
            },
          ],
        },
        business: [text(nasty)],
      }),
    );
    const { html } = await visit();
    expect(html).not.toMatch(/<script|<img|javascript:|"onmouseover/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; $&amp;');
  });

  it('keeps showing the last version while the server is down or restarting', async () => {
    const kept = new Map();
    const up = site(() => Response.json(published('Kept words')), kept);
    await up.visit();
    await up.visit();
    expect(up.writes).toEqual(['privacy']);
    for (const server of [down, () => new Response('', { status: 503 })]) {
      const { response, html } = await site(server, kept).visit();
      expect(response.status).toBe(200);
      expect(html).toContain('Kept words');
    }
  });

  it('says it cannot load the page when there is no copy either', async () => {
    const { response, html } = await site(down).visit();
    expect(response.status).toBe(503);
    expect(html).toContain('cannot be loaded just now');
    expect(html).not.toContain('not been written');
  });

  it('still answers in plain words when no store is bound', async () => {
    const { env, visit } = site(down);
    delete env.LEGAL;
    const { response, html } = await visit();
    expect(response.status).toBe(503);
    expect(html).toContain('cannot be loaded just now');
  });

  it('leaves the built page as it is when nothing is published', async () => {
    const { visit, writes } = site(() => Response.json({ published: null, business: [] }));
    const { response, html } = await visit();
    expect(response.status).toBe(200);
    expect(html).toBe(BUILT);
    expect(writes).toEqual([]);
  });

  it('answers HEAD without a body', async () => {
    const { visit } = site(() => Response.json(published('Words')));
    expect((await visit('HEAD')).html).toBe('');
  });

  it('refuses methods other than GET and HEAD with 405', async () => {
    let called = false;
    const { visit } = site(() => {
      called = true;
      return Response.json(published('Words'));
    });
    const { response, html } = await visit('POST');
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(html).toBe('');
    expect(called).toBe(false);
  });
});
