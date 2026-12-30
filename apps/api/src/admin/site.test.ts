import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { startApi, type RunningApi } from '../start';

const cluster = testDatabases();
const ORIGIN = 'https://admin.flicker.example.com';
const emailAdapter = createTestEmailAdapter();
let api: RunningApi;

class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = `10.0.0.${Math.floor(Math.random() * 250)}`;
  cookie = () => [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async send(method: string, path: string, body?: object, id: string = randomUUID()) {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: this.cookie(),
        'cf-connecting-ip': this.ip,
        ...(method !== 'GET' ? { 'x-record-id': id } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  }
  async ok(method: string, path: string, body?: object, id?: string) {
    const res = await this.send(method, path, body, id);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async refused(method: string, path: string, body: object | undefined, code: string) {
    const res = await this.send(method, path, body);
    expect([path, res.body.error?.code]).toEqual([path, code]);
  }
}

const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);

async function signIn(email: string): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', 'auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', 'auth/email-otp/verify', { email, otp });
  return browser;
}

async function setUpTwoStep(browser: Browser): Promise<void> {
  const { totpURI } = await browser.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await browser.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
}

interface MemberRow {
  level?: string;
  mayApprove?: boolean;
  mayChangePrices?: boolean;
  trialDaysMax?: number;
}
async function member(name: string, m: MemberRow) {
  const id = randomUUID();
  const email = `${name}@example.com`;
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind) VALUES ($1, $2, true, $3, 'admin')`,
    [id, email, name],
  );
  await sql(
    `INSERT INTO admin_members (user_id, level, may_approve, may_change_prices, trial_days_max)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      id,
      m.level ?? 'admin',
      m.mayApprove ?? false,
      m.mayChangePrices ?? false,
      m.trialDaysMax ?? 0,
    ],
  );
  const browser = await signIn(email);
  await setUpTwoStep(browser);
  return { id, email, browser };
}

let boss: Awaited<ReturnType<typeof member>>;
/** Every other right an admin can have. */
let clerk: Awaited<ReturnType<typeof member>>;

beforeAll(async () => {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      admin: cluster.url('flicker_admin', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter,
    logger: createLogger({ write: () => {} }),
    port: 0,
  });
  [boss, clerk] = await Promise.all([
    member('boss', { level: 'superadmin' }),
    member('clerk', { mayApprove: true, mayChangePrices: true, trialDaysMax: 14 }),
  ]);
}, 60_000);
afterAll(() => api?.stop());

const publish = (page: string, body: string, seen: number, id?: string, change?: object | null) =>
  boss.browser.send(
    'POST',
    `admin/site/${page}`,
    { body, seen, ...(change !== undefined ? { change } : {}) },
    id,
  );
const visitor = async (page: string) => (await new Browser().ok('GET', `site/${page}`)) as unknown;
const count = async () => (await sql('SELECT count(*)::int AS n FROM site_versions'))[0].n;

describe('the legal pages editor', () => {
  test('shows visitors nothing until something is published', async () => {
    expect(await visitor('privacy')).toEqual({ published: null, business: [] });
    expect((await new Browser().send('GET', 'site/business')).status).toBe(404);
    expect((await new Browser().send('GET', 'site/other')).status).toBe(404);
  });

  test('refuses everyone but a superadmin, on every route', async () => {
    const stranger = new Browser();
    const change = { body: 'Made-up words', seen: 0 };
    for (const [who, code] of [
      [clerk.browser, 'FORBIDDEN'],
      [stranger, 'UNAUTHORIZED'],
    ] as const) {
      await who.refused('GET', 'admin/site', undefined, code);
      await who.refused('GET', 'admin/site/privacy', undefined, code);
      await who.refused('GET', 'admin/site/privacy/1', undefined, code);
      await who.refused('POST', 'admin/site/privacy', change, code);
    }
    expect(await count()).toBe(0);
  });

  test('publishes, keeps every version, and logs who did it', async () => {
    expect((await publish('privacy', '## First\r\nMade-up words', 0)).status).toBe(200);
    expect(
      (await publish('privacy', '## Second\nMore made-up words', 1, undefined, null)).status,
    ).toBe(200);
    expect((await publish('business', 'Made-up Foods, 1 Sample Road', 0)).status).toBe(200);
    expect(await visitor('privacy')).toEqual({
      published: {
        number: 2,
        publishedAt: expect.any(String),
        blocks: [
          { type: 'heading', text: 'Second' },
          { type: 'text', parts: ['More made-up words'] },
        ],
      },
      business: [{ type: 'text', parts: ['Made-up Foods, 1 Sample Road'] }],
    });
    const shown = await boss.browser.ok('GET', 'admin/site/privacy');
    expect(shown.body).toBe('## Second\nMore made-up words');
    expect(shown.versions).toMatchObject([
      { number: 2, by: 'boss' },
      { number: 1, by: 'boss' },
    ]);
    expect((await boss.browser.ok('GET', 'admin/site/privacy/1')).body).toBe(
      '## First\nMade-up words',
    );
    const log = await sql(
      `SELECT details FROM admin_log WHERE action = 'site.published' AND user_id = $1 ORDER BY at`,
      [boss.id],
    );
    expect(log.map((r) => r.details)).toEqual([
      { page: 'privacy', version: 1 },
      { page: 'privacy', version: 2 },
      { page: 'business', version: 1 },
    ]);
  });

  test('refuses to replace a version the person has not seen, and does a repeat once', async () => {
    const before = await count();
    expect((await publish('terms', 'Made-up terms', 0, randomUUID())).status).toBe(200);
    expect((await publish('terms', 'Other words', 0)).body.error.code).toBe('CHANGED_MEANWHILE');
    const id = randomUUID();
    await publish('terms', 'New terms', 1, id, null);
    await publish('terms', 'New terms', 1, id, null);
    expect(await count()).toBe(before + 2);
  });

  test('asks whether the owners must agree again, with at least 30 days’ notice', async () => {
    const day = (n: number) =>
      new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
    const send = (change?: object | null) => publish('terms', 'Yet newer', 2, undefined, change);
    const before = await count();
    for (const change of [
      undefined,
      { startsOn: day(29), what: 'More' },
      { startsOn: day(30), what: ' ' },
    ]) {
      expect((await send(change)).status).toBe(400);
    }
    // There is nothing to compare a first version or the business details with.
    const asks = { startsOn: day(30), what: 'More' };
    expect((await publish('refunds', 'First', 0, undefined, asks)).status).toBe(400);
    expect((await publish('business', 'Other', 1, undefined, asks)).status).toBe(400);
    expect(await count()).toBe(before);
    expect((await send(asks)).status).toBe(200);
    expect((await boss.browser.ok('GET', 'admin/site/terms')).versions[0]).toMatchObject({
      number: 3,
      startsOn: day(30),
    });
    // The database holds it as well.
    await expect(
      sql(
        `INSERT INTO site_versions (page, number, body, published_by, asks_from, what_changed)
         VALUES ('terms', 4, 'x', $1, $2, 'More')`,
        [boss.id, day(29)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  test('refuses empty, over-long and null-character text', async () => {
    for (const body of ['', '  \n ', 'a'.repeat(20_001), 'a\u0000b']) {
      expect((await publish('refunds', body, 0)).status).toBe(400);
    }
    // The longest text in the widest script still fits in one request.
    expect((await publish('refunds', '\u0915'.repeat(20_000), 0)).status).toBe(200);
  });

  test('lets no role, not even the table owner, change or remove a version', async () => {
    for (const role of ['flicker_app', 'flicker_admin', 'flicker_auth', 'flicker_jobs']) {
      await withClient(cluster.url(role as 'flicker_app', 'control'), async (c) => {
        for (const text of [
          `UPDATE site_versions SET body = 'x'`,
          'DELETE FROM site_versions',
          'TRUNCATE site_versions',
        ]) {
          await expect(c.query(text)).rejects.toThrow('permission denied');
        }
      });
    }
    await withClient(cluster.url('flicker_owner', 'control'), async (c) => {
      for (const text of [
        `UPDATE site_versions SET body = 'x'`,
        'DELETE FROM site_versions',
        'TRUNCATE site_versions',
      ]) {
        await expect(c.query(text)).rejects.toMatchObject({
          code: '42501',
          message: 'This record cannot be changed',
        });
      }
    });
  });

  test('scopes column reads and refuses spoofed, non-superadmin, or blank inserts in the database', async () => {
    const insert = `INSERT INTO site_versions (page, number, body, published_by)
                    VALUES ('refunds', 99, 'x', $1)`;
    await withClient(cluster.url('flicker_app', 'control'), async (c) => {
      const read = await c.query(
        'SELECT page, number, body, published_at FROM site_versions LIMIT 1',
      );
      expect(read.rows).toHaveLength(1);
      await expect(c.query('SELECT published_by FROM site_versions LIMIT 1')).rejects.toThrow(
        'permission denied',
      );
      await expect(c.query(insert, [boss.id])).rejects.toThrow('permission denied');
    });
    await withClient(cluster.url('flicker_auth', 'control'), async (c) => {
      const read = await c.query('SELECT page, number FROM site_versions LIMIT 1');
      expect(read.rows).toHaveLength(1);
      await expect(c.query('SELECT body FROM site_versions LIMIT 1')).rejects.toThrow(
        'permission denied',
      );
      await expect(c.query('SELECT published_by FROM site_versions LIMIT 1')).rejects.toThrow(
        'permission denied',
      );
    });
    await withClient(cluster.url('flicker_admin', 'control'), async (c) => {
      await c.query(`SELECT set_config('app.user_id', $1, false)`, [clerk.id]);
      await expect(c.query(insert, [clerk.id])).rejects.toThrow('Only a superadmin');
      await expect(c.query(insert, [boss.id])).rejects.toThrow('Only the signed-in superadmin');

      await c.query(`SELECT set_config('app.user_id', $1, false)`, [boss.id]);
      await expect(c.query(insert, [clerk.id])).rejects.toThrow('Only the signed-in superadmin');
      await expect(
        c.query(
          `INSERT INTO site_versions (page, number, body, published_by)
           VALUES ('refunds', 99, E' \\t\\r\\n ', $1)`,
          [boss.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });

      await c.query('BEGIN');
      try {
        const stamped = await c.query<{ published_at: Date }>(
          `INSERT INTO site_versions (page, number, body, published_at, published_by)
           VALUES ('refunds', 99, 'Stamped check', '2020-01-01T00:00:00Z', $1)
           RETURNING published_at`,
          [boss.id],
        );
        expect(stamped.rows[0]?.published_at.getTime()).toBeGreaterThan(Date.now() - 60_000);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});
