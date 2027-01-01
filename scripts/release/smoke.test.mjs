import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./smoke.mjs', import.meta.url));

function runSmoke(args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, SMOKE_PATIENCE_MS: '1000' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (status) => done({ status, stderr }));
  });
}

async function withSite(pages, work, missing = [404, 'no-cache']) {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pathname === '/api/health') {
      if (req.method === 'POST') {
        res.writeHead(403).end();
        return;
      }
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname.startsWith('/assets/')) {
      const [status, keep] = typeof missing === 'function' ? missing() : missing;
      res.writeHead(status, { 'Cache-Control': keep }).end();
      return;
    }
    const body = pages[pathname] ?? '<title>Home</title>';
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      })
      .end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    await work(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

const legal = (business) =>
  `<article data-published="yes" data-business="${business ? 'yes' : 'no'}"></article>`;

describe('release smoke --launch', () => {
  it('fails when business details are not published yet', async () => {
    await withSite(
      { '/privacy': legal(false), '/terms': legal(false), '/refunds': legal(false) },
      async (url) => {
        const result = await runSmoke(['--launch', url]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('no published business details');
      },
    );
  });

  it('passes once legal pages and business details are published', async () => {
    await withSite(
      { '/privacy': legal(true), '/terms': legal(true), '/refunds': legal(true) },
      async (url) => {
        const result = await runSmoke(['--launch', url]);
        expect(result.status).toBe(0);
      },
    );
  });
});

describe('release smoke, a file that is not there', () => {
  it('asks again while the release still spreads', async () => {
    let asked = 0;
    await withSite(
      {},
      async (url) => expect((await runSmoke([url])).status).toBe(0),
      () => ((asked += 1) === 1 ? [200, 'no-cache'] : [404, 'no-cache']),
    );
    expect(asked).toBe(2);
  });

  it('fails when the site sends a page for it, or lets the browser keep the answer', async () => {
    for (const [missing, said] of [
      [[200, 'no-cache'], 'answered 200 instead of 404'],
      [[404, 'public, max-age=31536000, immutable'], 'may be kept by the browser'],
    ]) {
      await withSite(
        {},
        async (url) => {
          const result = await runSmoke([url]);
          expect(result.status).toBe(1);
          expect(result.stderr).toContain(said);
        },
        missing,
      );
    }
  });
});
