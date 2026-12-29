import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { checkPages } from '../pages-check.mjs';

// Shows that the check before a deploy still stops bad pages. Needs a browser: `pnpm pages`.
const headers = readFileSync(new URL('../../../infra/edge/_headers', import.meta.url), 'utf8');
const folders = [];
after(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));

function check(files, siteName) {
  const edge = mkdtempSync(join(tmpdir(), 'flicker-pages-'));
  folders.push(edge);
  for (const [name, text] of Object.entries({ _headers: headers, ...files })) {
    const file = join(edge, 'flicker-test/public', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return checkPages(edge, siteName);
}
const page = (body) => `<!doctype html><link rel="icon" href="data:,"><body>${body}</body>`;
const withScript = (script) => ({
  'index.html': page('<p>Hello</p><script src="/a.js"></script>'),
  'a.js': script,
});

async function stops(files, reason) {
  const { problems } = await check(files);
  assert.match(problems.join('\n'), reason);
}

test('a good page passes, also when the API says the visitor is not signed in', async () => {
  assert.deepEqual(await check(withScript("fetch('/api/staff-session')")), {
    count: 1,
    problems: [],
  });
});

test('an empty page is stopped', () => stops({ 'index.html': page('') }, /is empty/));

test('a page that breaks when it starts is stopped', () =>
  stops(withScript("throw new Error('broken at start')"), /broken at start/));

test('a script written into the page is stopped by its headers', () =>
  stops(
    { 'index.html': page('<p>Hello</p><script>document.title = 1</script>') },
    /Content Security Policy/,
  ));

test('a script from another address is stopped', () =>
  stops(
    { 'index.html': page('<p>Hello</p><script src="https://example.com/a.js"></script>') },
    /Content Security Policy/,
  ));

test('code made from text is stopped, even when the page catches the error', () =>
  stops(withScript('try { new Function("") } catch {}'), /script-src/));

test('a missing file is stopped', () =>
  stops(
    { 'index.html': page('<p>Hello</p><img src="/gone.png">'), '404.html': page('<p>Gone</p>') },
    /404/,
  ));

test('a refusal from anywhere but the API is still an error', () =>
  stops(
    { ...withScript("console.error('Failed to load resource: a status of 401 (x)')") },
    /status of 401/,
  ));

test('the name in the code is stopped once there is a real one', async () => {
  const files = {
    'index.html': page('<title>Flicker</title><p>Hello</p>'),
    'manifest.webmanifest': '{"name":"Flicker"}',
  };
  assert.deepEqual((await check(files, 'My Cafe')).problems, [
    'flicker-test: the installed app is not called My Cafe',
    'flicker-test /: does not say My Cafe',
  ]);
  assert.deepEqual((await check(files, '')).problems, []);
});

test('no pages at all is an error', () => stops({}, /No pages were found/));
