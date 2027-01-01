import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 0 browser checks for:
 * - apps/site (public site on a simulated slow phone, zero JS, strict CSP, a11y, keyboard)
 * - apps/order (diner app empty/unknown states, strict CSP, a11y, keyboard)
 */
const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const SITE_DIST = join(ROOT, 'apps/site/dist');
const ORDER_DIST = join(ROOT, 'apps/order/dist');
const HEADERS_FILE = join(ROOT, 'infra/edge/_headers');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const SITE_PAGES = [
  '/',
  '/features',
  '/demo',
  '/pricing',
  '/about',
  '/contact',
  '/help',
  '/privacy',
  '/terms',
  '/refunds',
  '/maintenance',
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

function parseBaseHeaders(strictNoScript: boolean): Record<string, string> {
  const raw = readFileSync(HEADERS_FILE, 'utf8');
  const lines = raw.split('\n\n')[0]?.split('\n').slice(1) ?? [];
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const match = /^\s+([\w-]+): (.*)$/.exec(line);
    if (match?.[1] && match[2]) headers[match[1]] = match[2];
  }
  if (strictNoScript) {
    headers['Content-Security-Policy'] =
      "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    headers['Permissions-Policy'] = (headers['Permissions-Policy'] ?? '').replace(
      'camera=(self)',
      'camera=()',
    );
  }
  return headers;
}

function startStatic(
  distDir: string,
  port: number,
  strictNoScript: boolean,
): Promise<{ server: Server; url: string }> {
  const baseHeaders = parseBaseHeaders(strictNoScript);
  const server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    const safeRel = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    let candidate = join(distDir, safeRel);
    let status = 200;
    if (pathname === '/') {
      candidate = join(distDir, 'index.html');
    } else if (!extname(candidate) && existsSync(`${candidate}.html`)) {
      candidate = `${candidate}.html`;
    } else if (!existsSync(candidate) || statSync(candidate).isDirectory()) {
      candidate = join(distDir, '404.html');
      status = 404;
      if (!existsSync(candidate)) {
        candidate = join(distDir, 'index.html');
        status = 200;
      }
    }
    const body = readFileSync(candidate);
    res.writeHead(status, {
      ...baseHeaders,
      'Content-Type': MIME[extname(candidate)] ?? 'application/octet-stream',
      'Content-Length': String(body.byteLength),
    });
    res.end(body);
  });
  return new Promise((resolveStart) => {
    server.listen(port, '127.0.0.1', () => {
      resolveStart({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function auditPage(page: Page, name: string, shot: boolean) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      `${name} ${colorScheme}`,
    ).toEqual([]);
    if (shot) {
      await page.screenshot({
        path: `test-results/stage0/${name}-${colorScheme}.png`,
        fullPage: true,
      });
    }
  }
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways, `${name} horizontal overflow`).toBeLessThanOrEqual(0);
}

test('public site works on a slow phone with zero JS, strict CSP, WCAG 2.2 AA, and keyboard Tab', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { server, url } = await startStatic(SITE_DIST, 4186, true);
  try {
    const errors: string[] = [];
    const jsRequests: string[] = [];
    let bytesTransferred = 0;

    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });
    page.on('request', (req) => {
      if (req.resourceType() === 'script' || req.url().endsWith('.js')) {
        jsRequests.push(req.url());
      }
    });
    page.on('response', (res) => {
      const len = Number(res.headers()['content-length'] ?? 0);
      if (Number.isFinite(len)) bytesTransferred += len;
    });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    // Slow 3G profile: 400ms RTT, ~50 KB/s (400 kbps) down and up.
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 400,
      downloadThroughput: (400 * 1024) / 8,
      uploadThroughput: (400 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.setViewportSize({ width: 360, height: 800 });

    const timings: { path: string; loadMs: number; bytes: number }[] = [];
    for (const path of SITE_PAGES) {
      bytesTransferred = 0;
      const start = Date.now();
      const res = await page.goto(`${url}${path}`, { waitUntil: 'load' });
      const loadMs = Date.now() - start;
      // Fonts can arrive after `load`. Each page waits for its own, or the next one is charged for them.
      await page.evaluate(async () => void (await document.fonts.ready));
      expect(res?.status(), path).toBe(200);
      expect(await page.locator('script').count(), `${path} scripts`).toBe(0);
      expect(bytesTransferred, `${path} bytes`).toBeLessThan(100 * 1024);
      expect(loadMs, `${path} slow 3G loadMs`).toBeLessThan(8_000);
      timings.push({ path, loadMs, bytes: bytesTransferred });

      const slug = path === '/' ? 'site-home' : `site-${path.slice(1)}`;
      const takeShot = ['/', '/features', '/pricing', '/privacy'].includes(path);
      await auditPage(page, `${slug}-360`, takeShot);
    }

    // All real routes must produce zero console or page errors.
    expect(errors).toEqual([]);

    // 404 route returns 404 and renders cleanly.
    const missing = await page.goto(`${url}/does-not-exist`, { waitUntil: 'load' });
    expect(missing?.status()).toBe(404);
    await auditPage(page, 'site-404-360', false);
    const unexpectedAfter404 = errors.filter((e) => !e.includes('404 (Not Found)'));
    expect(unexpectedAfter404).toEqual([]);
    errors.length = 0;

    // Desktop width check + keyboard Tab traversal on home page.
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.goto(`${url}/`, { waitUntil: 'load' });
    await auditPage(page, 'site-home-1366', true);

    const focusedTags: string[] = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? '',
        text: document.activeElement?.textContent?.trim() ?? '',
      }));
      focusedTags.push(`${info.tag}:${info.text}`);
    }
    expect(focusedTags.some((t) => t.startsWith('A:'))).toBe(true);
    expect(jsRequests).toEqual([]);
    expect(errors).toEqual([]);

    await testInfo.attach('slow-3g-timings', {
      body: JSON.stringify(timings, null, 2),
      contentType: 'application/json',
    });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('diner order app renders empty and unknown routes cleanly with strict CSP, WCAG 2.2 AA, and screenshots', async ({
  page,
}) => {
  const { server, url } = await startStatic(ORDER_DIST, 4184, false);
  try {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${url}/`);
    await expect(page.getByText('Scan the code on your table', { exact: true })).toBeVisible();
    await auditPage(page, 'diner-empty-360', true);

    await page.goto(`${url}/#/unknown/dock`);
    await expect(page.getByText('Scan the code on your table', { exact: true })).toBeVisible();
    await auditPage(page, 'diner-unknown-360', false);

    await page.setViewportSize({ width: 1366, height: 800 });
    await page.goto(`${url}/`);
    await expect(page.getByText('Scan the code on your table', { exact: true })).toBeVisible();
    await auditPage(page, 'diner-empty-1366', true);

    expect(errors).toEqual([]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
