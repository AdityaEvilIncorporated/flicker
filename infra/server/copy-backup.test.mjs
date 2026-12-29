import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./copy-backup.mjs', import.meta.url));
let dir;
let google;
let stored;
let broken;
let existing;
let hiccup;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'copy-'));
  stored = new Map();
  broken = () => false;
  existing = 412;
  hiccup = () => false;
  google = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.endsWith('/token')) {
      res.end(JSON.stringify({ access_token: 'made-up' }));
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    const name = url.searchParams.get('name');
    if (req.headers.authorization !== 'Bearer made-up') res.statusCode = 401;
    else if (hiccup()) res.statusCode = 403;
    else if (broken(name)) res.statusCode = 503;
    else if (url.searchParams.get('ifGenerationMatch') === '0' && stored.has(name)) {
      res.statusCode = existing;
    } else stored.set(name, body);
    res.end('{}');
  });
  await new Promise((done) => google.listen(0, '127.0.0.1', done));
});
afterEach(() => {
  google.close();
  rmSync(dir, { recursive: true, force: true });
});

function add(folder, text) {
  mkdirSync(join(dir, folder));
  writeFileSync(join(dir, folder, 'a.age'), text);
}

function addList(name, text) {
  mkdirSync(join(dir, 'deleted'), { recursive: true });
  writeFileSync(join(dir, 'deleted', name), text);
}

function run(...args) {
  const address = `http://127.0.0.1:${google.address().port}`;
  const child = spawn('node', [script, ...args], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      FLICKER_BACKUP_DIR: dir,
      FLICKER_BACKUP_BUCKET: 'b',
      FLICKER_METADATA_ADDRESS: address,
      FLICKER_STORAGE_ADDRESS: address,
    },
  });
  return new Promise((done) => child.once('close', done));
}

it('copies each finished backup once, and leaves unfinished ones', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  add('.unfinished-2026-12-28T06-00-00Z', 'half');
  expect(await run()).toBe(0);
  expect([...stored]).toEqual([['2026-12-28T00-00-00Z/a.age', 'one']]);
  stored.clear();
  expect(await run()).toBe(0);
  expect(stored.size).toBe(0);
});

it('says so when copying fails, and catches up the next time', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  broken = () => true;
  expect(await run()).toBe(1);
  broken = () => false;
  add('2026-12-28T06-00-00Z', 'two');
  expect(await run()).toBe(0);
  expect(stored.size).toBe(2);
});

it.each([412, 403])('goes on when a file is there and Google says %i', async (status) => {
  existing = status;
  add('2026-12-28T00-00-00Z', 'one');
  stored.set('2026-12-28T00-00-00Z/a.age', 'one');
  add('2026-12-28T06-00-00Z', 'two');
  expect(await run()).toBe(0);
  expect(stored.has('2026-12-28T06-00-00Z/a.age')).toBe(true);
  stored.clear();
  expect(await run()).toBe(0);
  expect(stored.size).toBe(0);
});

it('copies newer backups although an older one fails', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  add('2026-12-28T06-00-00Z', 'two');
  broken = (name) => name.startsWith('2026-12-28T00');
  expect(await run()).toBe(1);
  expect([...stored.keys()]).toEqual(['2026-12-28T06-00-00Z/a.age']);
});

it('fails when the account may add nothing', async () => {
  existing = 403;
  add('2026-12-28T00-00-00Z', 'one');
  stored.set('2026-12-28T00-00-00Z/a.age', 'one');
  expect(await run()).toBe(1);
});

it('asks again when a refusal was only a hiccup', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  add('2026-12-28T06-00-00Z', 'two');
  let refusals = 1;
  hiccup = () => refusals-- > 0;
  expect(await run()).toBe(0);
  expect(stored.size).toBe(2);
});

const LIST = '2026-12-28T00-05-00Z-0a1b2c3d.age';

it('copies new lists of deleted customers by themselves, each once', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  addList(LIST, 'list');
  addList(`.unfinished-${LIST}`, 'half');
  addList('.last', 'fingerprint');
  expect(await run('deleted')).toBe(0);
  expect([...stored]).toEqual([[`deleted/${LIST}`, 'list']]);
  // Still known after a full run, which copies the rest.
  expect(await run()).toBe(0);
  expect([...stored.keys()]).toEqual([`deleted/${LIST}`, '2026-12-28T00-00-00Z/a.age']);
  stored.clear();
  expect(await run('deleted')).toBe(0);
  expect(await run()).toBe(0);
  expect(stored.size).toBe(0);
});

it('copies the lists before the backups', async () => {
  add('2026-12-28T00-00-00Z', 'one');
  addList(LIST, 'list');
  expect(await run()).toBe(0);
  expect([...stored.keys()]).toEqual([`deleted/${LIST}`, '2026-12-28T00-00-00Z/a.age']);
});

it('says so when a list cannot be copied, and has nothing to do without one', async () => {
  expect(await run('deleted')).toBe(0);
  addList(LIST, 'list');
  broken = () => true;
  expect(await run('deleted')).toBe(1);
  broken = () => false;
  expect(await run('deleted')).toBe(0);
  expect(stored.size).toBe(1);
});
