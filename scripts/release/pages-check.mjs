/**
 * Opens every page of the four built sites in a real browser, with the headers they will have, and
 * fails on any error. A header that is too strict only shows up this way (L-131).
 * Runs before every deploy and on every pull request (`pnpm pages`).
 * Needs `pnpm --filter @flicker/web exec playwright install chromium`.
 */
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

/** What the server tells a visitor who is not signed in, whichever address they ask for. */
const SIGNED_OUT = JSON.stringify({
  error: { code: 'UNAUTHORIZED', message: 'Sign-in required' },
});

/** Finds a file the way Cloudflare Pages does: clean addresses, then the app's first page. */
function find(dir, path) {
  const tries = [path, `${path}.html`, join(path, 'index.html')];
  const hit = tries.map((t) => join(dir, t)).find((f) => existsSync(f) && statSync(f).isFile());
  // As on the real thing, a 404.html in a folder speaks for everything below it.
  const missing = ['404.html', join('/', path.split('/')[1] ?? '', '404.html')];
  if (!hit && missing.some((page) => existsSync(join(dir, page)))) return undefined;
  return hit ?? join(dir, 'index.html');
}

function serve(dir) {
  const blocks = readFileSync(join(dir, '_headers'), 'utf8').trim().split('\n\n');
  const read = (block) =>
    Object.fromEntries(
      block
        .split('\n')
        .map((r) => /^\s+([\w-]+): (.*)$/.exec(r))
        .filter(Boolean)
        .map((m) => [m[1], m[2]]),
    );
  const everyPage = read(blocks[0]);
  /** The rules for every page, and those of one page alone. Others are about storing files. */
  const headersOf = (path) => {
    const own = blocks.slice(1).find((b) => b.split('\n')[0] === path);
    return own === undefined ? everyPage : { ...everyPage, ...read(own) };
  };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(SIGNED_OUT);
      return;
    }
    const file = find(dir, decodeURIComponent(pathname));
    const headers = headersOf(pathname);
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

/** The browser reports every 401 as an error. Here it is the right answer, but only from the API. */
const isSignedOutAnswer = (message, base) =>
  message.location().url.startsWith(`${base}/api/`) &&
  /^Failed to load resource: .* 401 /.test(message.text());

/** The name in the code. Visitors must see the real one, once there is one (D-002). */
const CODE_NAME = /\bFlicker\b/;

/**
 * Opens every page of every site in `edge`. Gives the number of pages and what was wrong.
 * With a `siteName`, a page that still says the name in the code is wrong too.
 */
export async function checkPages(edge, siteName = process.env.SITE_NAME?.trim()) {
  const wrongName = (text) => siteName && !CODE_NAME.test(siteName) && CODE_NAME.test(text);
  const problems = [];
  let count = 0;
  const browser = await chromium.launch();
  try {
    for (const name of globSync('flicker-*', { cwd: edge })) {
      const dir = join(edge, name, 'public');
      const server = await serve(dir);
      const base = `http://127.0.0.1:${server.address().port}`;
      const manifest = join(dir, 'manifest.webmanifest');
      if (existsSync(manifest) && wrongName(readFileSync(manifest, 'utf8')))
        problems.push(`${name}: the installed app is not called ${siteName}`);
      for (const html of globSync('**/*.html', { cwd: dir })) {
        const path = `/${html.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
        const page = await browser.newPage();
        const note = (text) => problems.push(`${name} ${path}: ${text}`);
        page.on(
          'console',
          (m) => m.type() === 'error' && !isSignedOutAnswer(m, base) && note(m.text()),
        );
        page.on('pageerror', (e) => note(e.message));
        page.on('requestfailed', (r) => note(`${r.url()} was not loaded`));
        await page.goto(base + path, { waitUntil: 'networkidle' });
        const text = await page.locator('body').innerText();
        if (!text.trim()) note('is empty');
        if (wrongName(`${await page.title()} ${text}`)) note(`does not say ${siteName}`);
        await page.close();
        count += 1;
      }
      server.close();
    }
  } finally {
    await browser.close();
  }
  if (!count) problems.push('No pages were found. Build them first');
  return { count, problems: [...new Set(problems)] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { count, problems } = await checkPages(EDGE);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${count} pages open without errors, with their security headers on`);
}
