/**
 * Opens every page of the four built sites in a real browser, with the headers they will have, and
 * fails on any error. A header that is too strict only shows up this way (L-131).
 * Runs before every deploy. Needs `pnpm --filter @flicker/web exec playwright install chromium`.
 */
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EDGE = join(ROOT, 'tmp/release/edge');
const { chromium } = createRequire(join(ROOT, 'apps/web/package.json'))('@playwright/test');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

/** Finds a file the way Cloudflare Pages does: clean addresses, then the app's first page. */
function find(dir, path) {
  const tries = [path, `${path}.html`, join(path, 'index.html')];
  const hit = tries.map((t) => join(dir, t)).find((f) => existsSync(f) && statSync(f).isFile());
  return hit ?? (existsSync(join(dir, '404.html')) ? undefined : join(dir, 'index.html'));
}

function serve(dir) {
  // Only the rules for every page; the others are about storing files.
  const rules = readFileSync(join(dir, '_headers'), 'utf8').split('\n\n')[0].split('\n').slice(1);
  const headers = Object.fromEntries(
    rules
      .map((r) => /^\s+([\w-]+): (.*)$/.exec(r))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    const file = find(dir, decodeURIComponent(pathname));
    if (!file) {
      res.writeHead(404, headers).end();
      return;
    }
    res.writeHead(200, {
      ...headers,
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    });
    res.end(readFileSync(file));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const problems = [];
let count = 0;
const browser = await chromium.launch();
try {
  for (const name of globSync('flicker-*', { cwd: EDGE })) {
    const dir = join(EDGE, name, 'public');
    const server = await serve(dir);
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const html of globSync('**/*.html', { cwd: dir })) {
      const path = `/${html.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
      const page = await browser.newPage();
      const note = (text) => problems.push(`${name} ${path}: ${text}`);
      page.on('console', (m) => m.type() === 'error' && note(m.text()));
      page.on('pageerror', (e) => note(e.message));
      page.on('requestfailed', (r) => note(`${r.url()} was not loaded`));
      await page.goto(base + path, { waitUntil: 'networkidle' });
      if (!(await page.locator('body').innerText()).trim()) note('is empty');
      await page.close();
      count += 1;
    }
    server.close();
  }
} finally {
  await browser.close();
}
if (!count) problems.push('No pages were found. Build them first');
if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log(`${count} pages open without errors, with their security headers on`);
