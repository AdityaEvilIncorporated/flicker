import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';

// A page whose files do not load mends itself, or says so. Needs a browser: `pnpm pages`.
const at = (path) => new URL(`../../../${path}`, import.meta.url);
const { chromium } = createRequire(at('apps/web/package.json'))('@playwright/test');
const start = readFileSync(at('packages/config/start.js'), 'utf8');
const FOR_A_YEAR = 'public, max-age=31536000, immutable';
const HOME = `<!doctype html><head><link rel="icon" href="data:,"><script src="/start.js"></script>
  <script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body>`;

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

/** A site that answers for its script as `answer` says: with the page, as it was while a release spread. */
async function open(answer) {
  let asked = 0;
  const send = (res, status, type, body, keep = 'no-cache') =>
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': keep }).end(body);
  const server = createServer((req, res) => {
    if (req.url === '/') return send(res, 200, 'text/html', HOME);
    if (req.url === '/start.js') return send(res, 200, 'text/javascript', start);
    if (req.url !== '/assets/app.js') return send(res, 404, 'text/plain', '');
    asked += 1;
    const wrong = answer(asked);
    if (wrong === 'page') return send(res, 200, 'text/html', HOME, FOR_A_YEAR);
    if (wrong === 'missing') return send(res, 404, 'text/html', 'gone');
    const body = 'document.querySelector("#root").textContent = "The app is here"';
    return send(res, 200, 'text/javascript', body, FOR_A_YEAR);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  return {
    page,
    asked: () => asked,
    async close() {
      await page.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

test('a browser that was told to keep the wrong answer for a year gets the app', async () => {
  const site = await open((time) => (time === 1 ? 'page' : 'app'));
  await site.page.getByText('The app is here').waitFor({ timeout: 10_000 });
  assert.equal(await site.page.locator('#flicker-start').count(), 0);
  await site.close();
});

test('a file that comes late is asked for again', async () => {
  const site = await open((time) => (time <= 3 ? 'missing' : 'app'));
  await site.page.getByText('The app is here').waitFor({ timeout: 15_000 });
  await site.close();
});

test('a file that never comes ends in words and a button, not in an empty page', async () => {
  let broken = true;
  const site = await open(() => (broken ? 'missing' : 'app'));
  await site.page.getByText('Still loading').waitFor({ timeout: 15_000 });
  await site.page.getByText('This page did not load').waitFor({ timeout: 40_000 });
  const before = site.asked();
  await site.page.waitForTimeout(1_000);
  assert.equal(site.asked(), before);
  broken = false;
  await site.page.getByRole('button', { name: 'Try again' }).click();
  await site.page.getByText('The app is here').waitFor({ timeout: 15_000 });
  await site.close();
});
