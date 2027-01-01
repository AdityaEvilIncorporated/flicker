import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { onRequest } from './function.mjs';
import worker from './worker.mjs';

const file = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

/** The way a request travels: site, Function, Worker, then a pretend server. */
async function send(path, init, server) {
  const seen = [];
  const SERVER = {
    fetch: async (url, options) => {
      const request = new Request(url, options);
      seen.push(request);
      return server(request);
    },
  };
  const request = new Request(`https://app.example.test${path}`, init);
  const env = { API: { fetch: (r) => worker.fetch(r, { SERVER }) } };
  return { response: await onRequest({ request, env }), seen };
}

describe('the way to the server', () => {
  it('passes on the path, method, body, origin, cookies and address', async () => {
    const { response, seen } = await send(
      '/api/orders?page=2',
      {
        method: 'POST',
        body: '{"a":1}',
        headers: {
          Origin: 'https://app.example.test',
          Cookie: '__Host-a=1',
          'cf-connecting-ip': '203.0.113.7',
          'X-Record-Id': 'r1',
        },
      },
      () => new Response('ok', { status: 201 }),
    );
    expect(response.status).toBe(201);
    const [got] = seen;
    const url = new URL(got.url);
    expect([url.protocol, url.pathname, url.search]).toEqual(['http:', '/api/orders', '?page=2']);
    expect(got.method).toBe('POST');
    expect(await got.text()).toBe('{"a":1}');
    expect(got.headers.get('origin')).toBe('https://app.example.test');
    expect(got.headers.get('cookie')).toBe('__Host-a=1');
    expect(got.headers.get('cf-connecting-ip')).toBe('203.0.113.7');
    expect(got.headers.get('x-record-id')).toBe('r1');
  });

  it('drops address headers a visitor can make up', async () => {
    const { seen } = await send(
      '/api/health',
      { headers: { 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '1.1.1.1', forwarded: 'for=1' } },
      () => new Response('ok'),
    );
    expect([...seen[0].headers.keys()]).toEqual([]);
  });

  it('keeps every cookie the server sets, and does not follow redirects', async () => {
    const { response } = await send('/api/auth/x', {}, () => {
      const headers = new Headers({ Location: '/api/elsewhere' });
      headers.append('Set-Cookie', '__Host-a=1; Secure');
      headers.append('Set-Cookie', '__Host-b=2; Secure');
      return new Response(null, { status: 302, headers });
    });
    expect(response.status).toBe(302);
    expect(response.headers.getSetCookie()).toHaveLength(2);
  });

  it('passes live updates on as they arrive', async () => {
    let push;
    const body = new ReadableStream({ start: (c) => void (push = c) });
    const { response } = await send('/api/live', {}, () => new Response(body));
    const reader = response.body.getReader();
    push.enqueue(new TextEncoder().encode('data: 1\n\n'));
    const { value, done } = await reader.read();
    expect(done).toBe(false);
    expect(new TextDecoder().decode(value)).toBe('data: 1\n\n');
  });

  it('answers in the usual form when the server cannot be reached, without the reason', async () => {
    const { response } = await send('/api/health', {}, () => {
      throw new Error('tunnel 10.0.0.5 refused');
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    expect(JSON.parse(text).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(text).not.toContain('10.0.0.5');
  });

  it('shows a page, never code, when a form of the public site is not taken', async () => {
    const form = { method: 'POST', body: 'name=A' };
    const sent = await send('/api/enquiries', form, () => {
      return new Response(null, { status: 303, headers: { Location: '/message-sent' } });
    });
    expect(sent.response.headers.get('location')).toBe('/message-sent');
    const refused = await send('/api/enquiries', form, () => new Response('{}', { status: 429 }));
    const down = await send('/api/enquiries', form, () => {
      throw new Error('down');
    });
    for (const { response } of [refused, down]) {
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/message-not-sent');
    }
  });

  it('reaches nothing outside /api/', async () => {
    const { response, seen } = await send('/other', {}, () => new Response('ok'));
    expect(response.status).toBe(404);
    expect(seen).toHaveLength(0);
  });
});

describe('site settings', () => {
  it('spends the daily Function allowance on /api/ only', () => {
    expect(JSON.parse(file('_routes.json')).include).toEqual(['/api/*']);
  });

  it('allows no scripts from elsewhere and no inline scripts', () => {
    const csp = /Content-Security-Policy: (.*)/.exec(file('_headers'))[1];
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toMatch(/unsafe|https?:|\*/);
  });

  it('lets a browser keep no file without asking, as a missing one would stay missing', () => {
    expect(file('_headers')).toMatch(/Cache-Control: no-cache/);
    expect(file('_headers')).not.toMatch(/Cache-Control: .*(max-age|immutable)/);
  });

  it('lets pages reach a printer, and the payment page not', () => {
    expect(file('_headers')).toContain('usb=(self), bluetooth=(self)');
    expect(file('_headers_pay')).toContain('usb=()');
  });

  it('lets the payment page alone load the payment form, and no script in the page', () => {
    const rule = file('_headers_pay').trim();
    expect(rule.split('\n')[0]).toBe('/pay');
    // Cloudflare joins two policies, and a browser then follows the stricter one.
    expect(rule).toContain('! Content-Security-Policy');
    const csp = /Content-Security-Policy: (.*)/.exec(rule)[1];
    const scripts = csp.split('; ').find((part) => part.startsWith('script-src'));
    expect(scripts).toBe("script-src 'self' https://checkout.razorpay.com");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});
