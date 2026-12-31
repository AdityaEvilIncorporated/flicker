/**
 * The only way in to the server. It has no public address: the four sites call it through a
 * service binding, and it calls the server through the private link (specs/architecture.md).
 */
/** The forms of the public site, which has no scripts: a browser shows whatever comes back. */
const FORM = '/api/enquiries';
const notSent = () =>
  new Response(null, {
    status: 303,
    headers: { Location: '/message-not-sent', 'Cache-Control': 'no-store' },
  });
const UNAVAILABLE = 'SERVICE_UNAVAILABLE';

function failure(status, code, message) {
  const requestId = crypto.randomUUID();
  return Response.json(
    { error: { code, message, requestId } },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': requestId,
      },
    },
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return failure(404, 'NOT_FOUND', 'Not found');

    const headers = new Headers(request.headers);
    // The server trusts only cf-connecting-ip (L-132). Others could be made up by the visitor.
    for (const name of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'true-client-ip']) {
      headers.delete(name);
    }

    try {
      // The private link decides where this goes. The host here is only a label.
      const answer = await env.SERVER.fetch(`http://flicker.internal${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: 'manual',
        // Lets a body pass through as it arrives. Node needs it said; Cloudflare ignores it.
        duplex: 'half',
      });
      return url.pathname === FORM && answer.status !== 303 ? notSent() : answer;
    } catch {
      if (url.pathname === FORM) return notSent();
      // The server or the link is down. Pages show "offline" and keep what was entered.
      return failure(503, UNAVAILABLE, 'Service temporarily unavailable');
    }
  },
};
