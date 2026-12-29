/**
 * Pages Function behind /privacy, /terms and /refunds on the public site. It puts the newest
 * published text into the built page, and keeps a copy in Cloudflare's own store so that visitors
 * still see it while the server is down or restarting.
 */
const WAIT_MS = 4000;
const PLACE = /<article data-legal="[a-z]+" data-published="no">[\s\S]*?<\/article>/;
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]);
const DATE = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

function inline(parts) {
  return parts
    .map((part) => {
      if (typeof part === 'string') return escape(part);
      // Only web and email addresses are ever links, whatever the server says.
      if (!/^(https?:\/\/|mailto:)/.test(part.href)) return escape(part.text);
      return `<a href="${escape(part.href)}">${escape(part.text)}</a>`;
    })
    .join('');
}

function blocks(list) {
  return list
    .map((block) => {
      if (block.type === 'heading') return `<h2>${escape(block.text)}</h2>`;
      if (block.type === 'list') {
        return `<ul>${block.items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`;
      }
      return `<p>${inline(block.parts)}</p>`;
    })
    .join('');
}

export function legalText(page, { published, business }) {
  const details = business.length > 0 ? `<h2>Business details</h2>${blocks(business)}` : '';
  return (
    `<article data-legal="${page}" data-published="yes"` +
    ` data-version="${escape(published.number)}"` +
    ` data-business="${business.length > 0 ? 'yes' : 'no'}">` +
    `<p data-updated>Last updated ${escape(DATE.format(new Date(published.publishedAt)))}</p>` +
    `${blocks(published.blocks)}${details}</article>`
  );
}

const unavailable = (page) =>
  `<article data-legal="${page}" data-published="unknown">` +
  '<p>This page cannot be loaded just now. Please try again in a few minutes.</p></article>';

async function fromServer(page, request, env) {
  const headers = new Headers();
  const address = request.headers.get('cf-connecting-ip');
  // The server counts requests by visitor.
  if (address) headers.set('cf-connecting-ip', address);
  const response = await env.API.fetch(
    new Request(new URL(`/api/site/${page}`, request.url), {
      headers,
      signal: AbortSignal.timeout(WAIT_MS),
    }),
  );
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  return response.json();
}

/** Writes only what changed: the free plan allows far fewer writes than reads. */
async function keep(env, page, text) {
  if ((await env.LEGAL.get(page)) !== text) await env.LEGAL.put(page, text);
}

/** `headers` are the site's own security headers: Cloudflare adds none to what a Function sends. */
export function legalPage(page, headers) {
  return async ({ request, env, waitUntil }) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, HEAD' } });
    }
    const built = await env.ASSETS.fetch(new Request(new URL(`/${page}`, request.url)));
    if (!built.ok) return built;
    let html = await built.text();
    let status = 200;
    try {
      const data = await fromServer(page, request, env);
      // With nothing published, the built page already says so.
      if (data.published) {
        const text = legalText(page, data);
        html = html.replace(PLACE, () => text);
        waitUntil(keep(env, page, text).catch(() => {}));
      }
    } catch {
      // Also when no store is bound, which must not turn into a bare error.
      let kept = null;
      try {
        kept = await env.LEGAL.get(page);
      } catch {
        // Nothing to show instead.
      }
      if (!kept) status = 503;
      html = html.replace(PLACE, () => kept ?? unavailable(page));
    }
    return new Response(request.method === 'HEAD' ? null : html, {
      status,
      headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
    });
  };
}
