import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connectLive } from '@flicker/station/live/client';
import {
  DINER_ORIGIN,
  dish,
  openRestaurant,
  scan,
  type Answer,
  type Browser,
  type TestServer,
} from './qr-client';

/**
 * 30 tables of 3 phones that scan and order within one minute, then all 30 sending in one second,
 * with 3 staff screens open. Only ever against its own throwaway server on this computer.
 *
 *   pnpm --filter @flicker/api exec tsx e2e/qr-load.ts [docks, e.g. orders,tables,kitchen]
 *
 * `CPU=0.25` holds the server and its database to that share of one processor (Linux, as root).
 * Make `/sys/fs/cgroup/cpu/flicker-load-0.25` and the same under `cpuacct` before.
 */
const TABLES = 30;
const PHONES = 3;
const MINUTE = 60_000;
const QR = '/api/docks/qr';
const docks = (process.argv[2] ?? 'orders,tables,kitchen').split(',').filter((d) => d !== '');
const share = Number(process.env['CPU'] ?? 0);

const child = fork(fileURLToPath(new URL('./qr-load-server.ts', import.meta.url)), {
  // As on the real server.
  execArgv: ['--max-old-space-size=256', '--import', 'tsx'],
});
const asked = new Map<number, (answer: unknown) => void>();
const port = await new Promise<number>((resolve) => {
  child.on('message', (m: { port?: number; id?: number; answer?: unknown }) => {
    if (m.port !== undefined) resolve(m.port);
    else asked.get(m.id ?? 0)?.(m.answer);
  });
});
const ask = <T>(name: string, arg: unknown) =>
  new Promise<T>((resolve) => {
    const id = asked.size + 1;
    asked.set(id, resolve as (answer: unknown) => void);
    child.send({ id, ask: name, arg });
  });
const base = `http://127.0.0.1:${port}`;
const world: TestServer = {
  addRestaurant: (list) => ask('addRestaurant', list),
  otp: (email) => ask('otp', email),
};

const shop = await openRestaurant(world, base, docks, { tables: TABLES, dishes: 150 });

const status = (name: string) =>
  Number(
    new RegExp(`${name}:\\s+(\\d+)`).exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))?.[1],
  ) / 1024;
const group = `/sys/fs/cgroup/cpu/flicker-load-${share}`;
const counted = `/sys/fs/cgroup/cpuacct/flicker-load-${share}`;
if (share > 0) {
  for (const dir of [group, counted]) if (!existsSync(dir)) throw new Error(`Make ${dir} first`);
  writeFileSync(`${group}/cpu.cfs_quota_us`, String(Math.round(share * 100_000)));
  // The server, and the database with all its helpers, which are its children.
  const { spawnSync } = await import('node:child_process');
  const tree = [child.pid ?? 0];
  for (const pid of tree) {
    const kids = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout;
    tree.push(...kids.split('\n').filter(Boolean).map(Number));
  }
  for (const pid of tree) {
    for (const dir of [group, counted]) writeFileSync(`${dir}/cgroup.procs`, String(pid));
  }
}
const cpuUsed = () => Number(readFileSync(`${counted}/cpuacct.usage`, 'utf8'));

// What was asked, how long it took, and what went wrong.
interface Asked {
  readonly who: 'diner' | 'staff';
  readonly what: string;
  readonly ms: number;
  readonly status: number;
  readonly code?: string | undefined;
}
let log: Asked[] = [];
const timed = (who: Asked['who'], browser: Pick<Browser, 'send'>) =>
  async function send(method: string, path: string, body?: unknown): Promise<Answer> {
    const from = performance.now();
    const res = await browser.send(method, path, body);
    const what = `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id').replace(/\?.*/, '')}`;
    log.push({
      who,
      what,
      ms: performance.now() - from,
      status: res.status,
      code: res.body?.error?.code,
    });
    return res;
  };
/** As `LIVE_EVERY_MS` of the screens. */
const PAUSE_MS = 2_000;
/** As a screen does: the first change at once, then one load for all that follow in a moment. */
function screen(load: () => Promise<unknown>) {
  let busy = false;
  let again = false;
  return async function reload(): Promise<void> {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    do {
      again = false;
      await Promise.all([load(), wait(PAUSE_MS)]);
    } while (again);
    busy = false;
  };
}
const cookie = (jar: Browser['jar']) => [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
let connections = 0;
const listen = (url: string, jar: Browser['jar'], from: string, reload: () => Promise<void>) =>
  connectLive({
    url: base + url,
    onReload: () => void reload(),
    onChange: (notices) => {
      if (notices.some((n) => !('dockId' in n) || n.dockId === 'qr')) void reload();
    },
    onSignedOut: () => undefined,
    fetch: (input, init) => {
      connections++;
      return fetch(input, {
        ...init,
        headers: {
          ...(init?.headers as object),
          origin: DINER_ORIGIN,
          cookie: cookie(jar),
          'cf-connecting-ip': from,
        },
      });
    },
  });

const live: { close(): void }[] = [];
const accepting = new Set<string>();
const sentAt = new Map<string, number>();
const seenAfter: number[] = [];
const accepted = new Set<string>();
const tills = [shop.owner, await shop.waiter(), await shop.waiter()];
// Setting up used most of what the owner may ask in a minute.
await wait(50_000);
for (const [i, till] of tills.entries()) {
  const send = timed('staff', till);
  const reload = screen(async () => {
    const [waiting] = await Promise.all(
      [
        `${QR}/orders?status=waiting&sort=oldest&limit=50`,
        `${QR}/orders?open=kept&sort=oldest&limit=50`,
        `${QR}/calls`,
        `${QR}/service`,
      ].map((path) => send('GET', path)),
    );
    for (const order of (waiting?.body.orders ?? []) as { orderId: string }[]) {
      const { orderId } = order;
      if (accepting.has(orderId)) continue;
      accepting.add(orderId);
      seenAfter.push(performance.now() - (sentAt.get(orderId) ?? NaN));
      // A person needs a moment.
      void wait(1000).then(async () => {
        const res = await send('POST', `${QR}/orders/${orderId}/accept`, {});
        if (res.status === 200) accepted.add(orderId);
      });
    }
  });
  await reload();
  live.push(listen('/api/live', till.jar, `100.65.0.${i}`, reload));
}

log = [];
connections = 0;
const usedBefore = share > 0 ? cpuUsed() : 0;
let peak = 0;
const watch = setInterval(() => (peak = Math.max(peak, status('VmRSS'))), 500);
const startedAt = performance.now();
const until = (ms: number) => wait(Math.max(0, startedAt + ms - performance.now()));
const pick = () => shop.items[Math.floor(Math.random() * shop.items.length)]?.id ?? '';

const visits = await Promise.all(
  shop.tables.flatMap((table, t) =>
    Array.from({ length: PHONES }, async (_, p) => {
      // Tables arrive over 20 seconds, the phones of one table within 5.
      await until((t / TABLES) * 20_000 + Math.random() * 5000);
      const phone = await scan(base, table.code, `100.66.${t}.${p}`);
      log.push(
        ...Array.from({ length: 3 }, () => ({
          who: 'diner' as const,
          what: 'scan',
          ms: 0,
          status: 200,
        })),
      );
      const send = timed('diner', phone);
      const reload = screen(() => send('GET', `${phone.at}/state`));
      await Promise.all([send('GET', `${phone.at}/menu`), reload()]);
      live.push(listen(`/api/visits/${phone.visitId}/live`, phone.jar, `100.66.${t}.${p}`, reload));
      return { t, p, phone, send, reload };
    }),
  ),
);
async function sendCart({ phone, send }: (typeof visits)[number]) {
  const orderId = randomUUID();
  sentAt.set(orderId, performance.now());
  await send('POST', `${phone.at}/cart/send`, { orderId });
}
// Two dishes each, then one of them sends, spread to the end of the minute.
await Promise.all(
  visits.map(async (visit) => {
    const { t, p, phone, send } = visit;
    await until(25_000 + (t / TABLES) * 25_000 + Math.random() * 5000);
    for (let i = 0; i < 2; i++) {
      await send('POST', `${phone.at}/cart/items`, { item: dish(pick()) });
      await wait(1000);
    }
    if (p !== 0) return;
    await until(35_000 + (t / TABLES) * 22_000);
    await sendCart(visit);
  }),
);
await until(MINUTE);
await wait(3000);
const minute = log;
const minuteConnections = connections;
const minuteCpu = share > 0 ? (cpuUsed() - usedBefore) / 1e9 : NaN;

// Everybody at once.
log = [];
const first = visits.filter((v) => v.p === 0);
for (const { phone, send } of first) {
  await send('POST', `${phone.at}/cart/items`, { item: dish(pick()) });
}
log = [];
const burstAt = performance.now();
await Promise.all(first.map(sendCart));
const burstMs = performance.now() - burstAt;
for (let i = 0; i < 300 && accepted.size < TABLES * 2; i++) await wait(100);
const burst = log;
clearInterval(watch);

const say = (text: string) => process.stdout.write(`${text}\n`);
const at = (list: readonly number[], part: number) =>
  Math.round([...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * part)] ?? NaN);
function table(name: string, list: readonly Asked[]) {
  say(`\n${name}`);
  const rows = new Map<string, Asked[]>();
  const add = (key: string, a: Asked) => rows.set(key, [...(rows.get(key) ?? []), a]);
  for (const a of list) {
    if (a.what === 'scan') continue;
    add(a.what.startsWith('GET') ? 'all reads' : 'all writes', a);
    add(a.what, a);
  }
  for (const [what, all] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
    const ms = all.map((a) => a.ms);
    const failed = all.filter((a) => a.status >= 400).map((a) => `${a.status} ${a.code ?? ''}`);
    say(
      `${what.padEnd(48)} ${String(all.length).padStart(5)}  p50 ${at(ms, 0.5)}  p95 ${at(ms, 0.95)}  p99 ${at(ms, 0.99)} ms` +
        (failed.length > 0 ? `  FAILED ${failed.length}: ${[...new Set(failed)].join()}` : ''),
    );
  }
}
say(`docks: menu, qr, ${docks.join(', ')}. Processor: ${share || 'not held back'}`);
table('The minute', minute);
table('All 30 in one second, and what follows', burst);

const held = await shop.owner.ok('GET', `${QR}/orders?status=accepted&limit=1`);
const diners = minute.filter((a) => a.who === 'diner').length;
const staff = minute.filter((a) => a.who === 'staff').length;
say(`
Orders sent ${sentAt.size}, accepted ${accepted.size}, on the server ${held.total}
A waiter's screen had an order after: p50 ${at(seenAfter, 0.5)}, p95 ${at(seenAfter, 0.95)} ms
30 sends in one second answered within ${Math.round(burstMs)} ms
Memory of the server: ${Math.round(peak)} MB at most
Processor in the minute: ${minuteCpu.toFixed(1)} s of 60
Requests in the minute: ${diners} by ${visits.length} phones, ${staff} by 3 staff screens, ${minuteConnections} live connections`);

for (const connection of live) connection.close();
// What is still under way does not matter any more.
process.on('unhandledRejection', () => undefined);
child.disconnect();
await new Promise((resolve) => child.once('exit', resolve));
process.exit(0);
