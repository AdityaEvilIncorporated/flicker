import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { addDays, dayInIndia } from '../admin/billing';
import { startApi, type RunningApi } from '../start';

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const emailAdapter = createTestEmailAdapter();
const logs: string[] = [];
let api: RunningApi;

function dock(manifest: Pick<DockManifest, 'id' | 'number' | 'name' | 'requiresDocks'>) {
  return defineDock({
    manifest: {
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      events: { sends: [], consumes: [] },
      settings: { showClosed: { label: 'Show closed', type: 'boolean', default: true } },
      setupQuestions: [
        { key: 'showClosed', prompt: 'Show closed ones?' },
        { key: 'notASetting', prompt: 'Nowhere to keep this' },
      ],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Works.', whenOff: 'Stops.' },
      ...manifest,
    },
    registerRoutes() {},
    openItems: async () => [],
  });
}
const docks = [
  dock({ id: 'menu', number: 1, name: 'Menu', requiresDocks: [] }),
  dock({ id: 'qr', number: 8, name: 'QR ordering', requiresDocks: ['menu'] }),
];

class Browser {
  readonly jar = new Map<string, string>();
  constructor(
    readonly ip = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  ) {}
  async send(method: string, path: string, body?: object, given?: string) {
    // A new record's id is also the request's.
    const id = given ?? (body as { id?: string } | undefined)?.id ?? randomUUID();
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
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

const codeFor = (email: string) =>
  vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });

async function enter(
  email: string,
  way: 'signup' | 'email-otp' = 'signup',
  ip?: string,
): Promise<Browser> {
  const browser = new Browser(ip);
  await browser.ok('POST', `auth/${way}/send`, { email });
  const otp = await codeFor(email);
  await browser.ok('POST', `auth/${way}/verify`, { email, otp });
  return browser;
}

const address = () => `person-${randomUUID()}@example.com`;
let termsVersion = '1';
let privacyVersion = '1';
/** Made up. The GSTIN has the right check digit and belongs to nobody. */
const legal = {
  legalName: 'Sample Foods',
  address: '1 Sample Road, Pune 411001',
  gstin: '27ABCDE1234F1Z0',
  fssai: '10000000000001',
};
const ask = (over: object = {}) => ({
  id: randomUUID(),
  restaurantName: 'Test Cafe',
  city: 'Pune',
  legal,
  contactName: 'Asha',
  businessType: 'cafe',
  dockIds: ['menu'],
  agreed: true,
  termsVersion,
  privacyVersion,
  ...over,
});

async function owner(over: object = {}) {
  const email = address();
  const browser = await enter(email);
  const body = ask(over);
  await browser.ok('POST', 'signup/request', body);
  return { email, browser, id: body.id };
}

let boss: Browser;
const mailTo = (email: string) => emailAdapter.outbox.filter((m) => m.to === email);
const approve = (id: string, dockIds = ['menu']) =>
  boss.ok('POST', `admin/requests/${id}/approve`, {
    lines: dockIds.map((dockId) => ({ dockId, kind: 'paid', pricePaise: 100_00 })),
    seen: null,
  });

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
    name: 'Sample Name',
    logger: createLogger({
      write: (line) => (line.includes('pgCode') && process.stderr.write(line), logs.push(line)),
    }),
    port: 0,
    docks,
  });
  const id = randomUUID();
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
     VALUES ($1, 'boss@example.com', true, 'Boss', 'admin')`,
    [id],
  );
  await sql(`INSERT INTO admin_members (user_id, level) VALUES ($1, 'superadmin')`, [id]);
  boss = await enter('boss@example.com', 'email-otp');
  const { totpURI } = await boss.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await boss.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
  for (const dockId of ['menu', 'qr']) {
    await boss.ok('POST', `admin/prices/${dockId}`, {
      pricePaise: 100_00,
      floorPaise: 100_00,
      release: 'live',
    });
  }
}, 120_000);

afterAll(async () => {
  await api.stop();
});

describe('before legal pages are published', () => {
  test('refuses signup clearly when terms or privacy is unpublished', async () => {
    const email = address();
    const browser = await enter(email);
    expect(await browser.ok('GET', 'signup')).toMatchObject({
      termsVersion: null,
      privacyVersion: null,
    });
    const first = ask();
    await browser.refused('POST', 'signup/request', first, 'SERVICE_UNAVAILABLE');
    expect(await sql(`SELECT id FROM tenants WHERE id = $1`, [first.id])).toEqual([]);

    // Only terms published: still refused until privacy is published too.
    await boss.ok('POST', 'admin/site/terms', { body: 'Placeholder terms v1.', seen: 0 });
    expect(await browser.ok('GET', 'signup')).toMatchObject({
      termsVersion: '1',
      privacyVersion: null,
    });
    const second = ask();
    await browser.refused('POST', 'signup/request', second, 'SERVICE_UNAVAILABLE');
    expect(await sql(`SELECT id FROM tenants WHERE id = $1`, [second.id])).toEqual([]);
  });
});

describe('signing up', () => {
  beforeAll(async () => {
    await boss.ok('POST', 'admin/site/privacy', { body: 'Placeholder privacy v1.', seen: 0 });
    termsVersion = '1';
    privacyVersion = '1';
  });

  test('a new address gets a sign-in only once it shows the code', async () => {
    const email = address();
    const browser = new Browser();
    await browser.ok('POST', 'auth/signup/send', { email });
    const otp = await codeFor(email);
    const people = () => sql(`SELECT email_verified FROM auth_users WHERE email = $1`, [email]);
    expect(await people()).toEqual([]);
    await browser.refused(
      'POST',
      'auth/signup/verify',
      { email, otp: otp === '000000' ? '111111' : '000000' },
      'UNAUTHORIZED',
    );
    expect(await people()).toEqual([]);
    await browser.ok('POST', 'auth/signup/verify', { email, otp });
    expect(await people()).toEqual([{ email_verified: true }]);
    expect((await browser.ok('GET', 'signup')).restaurant).toBeNull();
    // And the same person signs in the ordinary way afterwards.
    await enter(email, 'email-otp');
  });

  test('sign-in still sends nothing to an address nobody has', async () => {
    const email = address();
    await new Browser().ok('POST', 'auth/email-otp/send', { email });
    await new Promise((r) => setTimeout(r, 300));
    expect(mailTo(email)).toEqual([]);
  });

  test('asks once, waits, and cannot open anything', async () => {
    const { browser, email, id } = await owner({
      dockIds: ['qr'],
      contactPhone: '+91 90000 00000',
    });
    const seen = await browser.ok('GET', 'signup');
    expect(seen.restaurant).toMatchObject({ id, state: 'new', status: 'pending' });
    expect(seen).toMatchObject({ termsVersion: '1', privacyVersion: '1' });
    // QR ordering cannot work without Menu.
    expect(seen.restaurant.dockIds).toEqual(['menu', 'qr']);
    expect(
      await sql(
        `SELECT contact_email, agreed_at IS NOT NULL AS agreed, terms_version, privacy_version
           FROM signup_requests
          WHERE tenant_id = $1`,
        [id],
      ),
    ).toEqual([
      {
        contact_email: email,
        agreed: true,
        terms_version: '1',
        privacy_version: '1',
      },
    ]);
    await browser.refused('POST', 'auth/select-tenant', { tenantId: id }, 'FORBIDDEN');
    await browser.refused('GET', 'signup/setup', undefined, 'UNAUTHORIZED');
    // The same request again is the same one; another is refused while this one waits.
    await browser.ok('POST', 'signup/request', ask({ id, dockIds: ['qr'] }));
    await browser.refused('POST', 'signup/request', ask(), 'CONFLICT');
    expect(await sql(`SELECT count(*)::int AS n FROM tenants WHERE id = $1`, [id])).toEqual([
      { n: 1 },
    ]);
  });

  test('offers what is live and names no price, not even the starting one', async () => {
    const release = (body: object) => boss.ok('POST', 'admin/prices/qr', body);
    const offered = async () => {
      const state = await (await enter(address())).ok('GET', 'signup');
      expect(JSON.stringify(state)).not.toMatch(/10000|"pricePaise":[^n]/);
      return state.features
        .filter((f: { available: boolean }) => f.available)
        .map((f: { dockId: string }) => f.dockId);
    };
    const all = await offered();
    expect(all).toEqual(expect.arrayContaining(['menu', 'qr', 'billing', 'delivery', 'rewards']));
    // Those wait, for a CA or for more time.
    for (const id of ['bar', 'games', 'meal-plans', 'catering', 'outlets']) {
      expect(all).not.toContain(id);
    }
    try {
      await release({ pricePaise: null, floorPaise: null, release: 'live' });
      expect(await offered()).toEqual(all);
      await owner({ dockIds: ['qr'] });
      await release({ pricePaise: 100_00, floorPaise: 100_00, release: 'beta' });
      expect(await offered()).toEqual(all.filter((id: string) => id !== 'qr'));
    } finally {
      await release({ pricePaise: 100_00, floorPaise: 100_00, release: 'live' });
    }
  });

  test('refuses what is not on offer, an unknown kind and no agreement', async () => {
    const browser = await enter(address());
    await browser.refused('POST', 'signup/request', ask({ dockIds: ['bar'] }), 'VALIDATION_FAILED');
    await browser.refused('POST', 'signup/request', ask({ dockIds: [] }), 'VALIDATION_FAILED');
    await browser.refused(
      'POST',
      'signup/request',
      ask({ businessType: 'x' }),
      'VALIDATION_FAILED',
    );
    await browser.refused('POST', 'signup/request', ask({ agreed: false }), 'VALIDATION_FAILED');
  });

  test('refuses words that cannot be seen or that mislead, in any language', async () => {
    let browser = await enter(address());
    for (const bad of ['a\u0000b', '\u200B\u200B', '\u3164', 'Cafe \u202Eevorppa', 'a\nb']) {
      // A new person each time: one person may only send so many requests an hour.
      browser = await enter(address());
      for (const field of ['restaurantName', 'city', 'contactName']) {
        await browser.refused('POST', 'signup/request', ask({ [field]: bad }), 'VALIDATION_FAILED');
      }
    }
    // Joiners are part of ordinary spelling in Indian languages.
    await browser.ok('POST', 'signup/request', ask({ restaurantName: 'क्\u200Dष भोजनालय 2' }));
  });

  test('needs an owner’s own sign-in', async () => {
    await new Browser().refused('GET', 'signup', undefined, 'UNAUTHORIZED');
    await new Browser().refused('POST', 'signup/request', ask(), 'UNAUTHORIZED');
    await boss.refused('POST', 'signup/request', ask(), 'FORBIDDEN');
  });

  test('one owner never sees or answers another’s request', async () => {
    const a = await owner({ restaurantName: 'Cafe A' });
    const b = await owner({ restaurantName: 'Cafe B' });
    expect((await a.browser.ok('GET', 'signup')).restaurant.name).toBe('Cafe A');
    await boss.ok('POST', `admin/requests/${b.id}/ask`, { question: 'How many tables?' });
    await a.browser.refused(
      'POST',
      'signup/answer',
      { question: 'How many tables?', answer: 'Ten' },
      'CHANGED_MEANWHILE',
    );
    expect((await a.browser.ok('GET', 'signup')).restaurant.question).toBeNull();
  });

  test('legal details come with the request, can be corrected while it waits, and stay apart', async () => {
    const a = await owner();
    const b = await owner({ legal: { ...legal, legalName: 'Other Foods', gstin: null } });
    const mine = async (who: typeof a) => (await who.browser.ok('GET', 'signup')).restaurant.legal;
    expect(await mine(a)).toEqual(legal);
    expect(await mine(b)).toMatchObject({ legalName: 'Other Foods', gstin: null });
    expect((await boss.ok('GET', `admin/requests/${a.id}`)).legal).toEqual(legal);

    const corrected = { ...legal, fssai: '10000000000002' };
    await a.browser.refused(
      'POST',
      'signup/legal',
      { ...legal, gstin: '27ABCDE1234F1' },
      'VALIDATION_FAILED',
    );
    await a.browser.ok('POST', 'signup/legal', corrected);
    expect(await mine(a)).toEqual(corrected);
    expect(await mine(b)).toMatchObject({ legalName: 'Other Foods' });
    const actions = async (id: string) =>
      withClient(cluster.url('postgres', 'data'), async (c) =>
        (
          await c.query<{ action: string }>(
            `SELECT action FROM activity_log WHERE tenant_id = $1 ORDER BY at`,
            [id],
          )
        ).rows.map((r) => r.action),
      );
    expect(await actions(a.id)).toEqual(['legal.changed', 'legal.change_asked', 'legal.changed']);
    expect(await actions(b.id)).toEqual(['legal.changed']);

    // Once approved they are changed in the settings, and the team still sees the newest.
    await approve(a.id);
    await a.browser.refused('POST', 'signup/legal', legal, 'CHANGED_MEANWHILE');
    await a.browser.ok('POST', 'auth/select-tenant', { tenantId: a.id });
    expect(await a.browser.ok('GET', 'legal')).toEqual({ legal: corrected });
    await a.browser.ok('PUT', 'legal', { ...corrected, gstin: null });
    expect((await boss.ok('GET', `admin/restaurants/${a.id}`)).legal).toMatchObject({
      gstin: null,
    });
    expect(logs.join('')).not.toMatch(/Other Foods|27ABCDE1234F1Z|1000000000000/);
  });

  test('a request without legal details is refused, and an older one without them is asked', async () => {
    const email = address();
    const browser = await enter(email);
    await browser.refused('POST', 'signup/request', ask({ legal: undefined }), 'VALIDATION_FAILED');
    const body = { id: randomUUID() };
    // From before the details were asked for.
    const [user] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [email]);
    await sql(
      `INSERT INTO tenants (id, name, city, created_by) VALUES ($1, 'Old Cafe', 'Pune', $2)`,
      [body.id, user.id],
    );
    await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
      body.id,
      user.id,
    ]);
    await sql(
      `INSERT INTO signup_requests (tenant_id, contact_name, contact_email) VALUES ($1, 'Asha', $2)`,
      [body.id, email],
    );
    expect((await browser.ok('GET', 'signup')).restaurant.legal).toBeNull();
    expect((await boss.ok('GET', `admin/requests/${body.id}`)).legal).toBeNull();
    await browser.ok('POST', 'signup/legal', legal);
    expect((await browser.ok('GET', 'signup')).restaurant.legal).toEqual(legal);
  });

  test('the database lets a sign-in add details only to its own waiting restaurant', async () => {
    const a = await owner();
    const b = await owner();
    const [user] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [a.email]);
    const add = (tenantId: string) =>
      withClient(cluster.url('flicker_auth', 'control'), async (c) => {
        await c.query(`SELECT set_config('app.user_id', $1, false)`, [user.id]);
        await c.query(
          `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, fssai)
           VALUES ($1, gen_random_uuid(), 'X', 'Y', '10000000000001')`,
          [tenantId],
        );
        return (await c.query(`SELECT DISTINCT tenant_id FROM tenant_legal`)).rows;
      });
    expect(await add(a.id)).toEqual([{ tenant_id: a.id }]);
    await expect(add(b.id)).rejects.toMatchObject({ code: '42501' });
    await approve(a.id);
    await expect(add(a.id)).rejects.toMatchObject({ code: '42501' });
  });

  test('takes a question and an answer, and writes to the owner without the details', async () => {
    const { browser, email, id } = await owner({ restaurantName: 'Marker Cafe' });
    const before = mailTo(email).length;
    const change = randomUUID();
    const question = { question: 'Marker question about tables?' };
    await boss.ok('POST', `admin/requests/${id}/ask`, question, change);
    await boss.ok('POST', `admin/requests/${id}/ask`, question, change);
    const mail = mailTo(email).slice(before);
    expect(mail).toHaveLength(1);
    // Every email carries the name from the server's setting, the sign-in code too.
    expect(mailTo(email).map((m) => m.subject.includes('Sample Name'))).not.toContain(false);
    expect(mail[0]?.subject + ' ' + mail[0]?.text).not.toMatch(/marker|tables/i);

    expect((await browser.ok('GET', 'signup')).restaurant).toMatchObject({
      state: 'question',
      question: question.question,
    });
    // The team asked again while the owner was reading the first question.
    const newer = { question: 'And how many seats?' };
    await boss.ok('POST', `admin/requests/${id}/ask`, newer);
    await browser.refused(
      'POST',
      'signup/answer',
      { ...question, answer: 'Ten tables' },
      'CHANGED_MEANWHILE',
    );
    expect((await boss.ok('GET', `admin/requests/${id}`)).answer).toBeNull();
    await browser.ok('POST', 'signup/answer', { ...newer, answer: 'Ten tables' });
    expect((await boss.ok('GET', `admin/requests/${id}`)).answer).toBe('Ten tables');
  });

  test('a declined owner is told why, gets one email and may ask again', async () => {
    const { browser, email, id } = await owner();
    const before = mailTo(email).length;
    await boss.ok('POST', `admin/requests/${id}/decline`, { reason: 'Marker reason here' });
    const mail = mailTo(email).slice(before);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.text).not.toContain('Marker');
    expect((await browser.ok('GET', 'signup')).restaurant).toMatchObject({
      state: 'declined',
      declineReason: 'Marker reason here',
    });
    await browser.ok('POST', 'signup/request', ask());
    expect((await browser.ok('GET', 'signup')).restaurant.state).toBe('new');
  });

  test('once approved the owner opens the restaurant and answers its setup questions', async () => {
    const { browser, email, id } = await owner({ dockIds: ['menu', 'qr'] });
    const before = mailTo(email).length;
    await approve(id, ['menu', 'qr']);
    expect(mailTo(email).slice(before)).toHaveLength(1);
    expect((await browser.ok('GET', 'signup')).restaurant.state).toBe('approved');

    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    // Nothing works before the yes to the features and the price.
    const states = async () =>
      (await browser.ok('GET', 'docks/switches')).docks.map((d: { state: string }) => d.state);
    expect(await states()).toEqual(['unapproved', 'unapproved']);
    const { offer, mustAgree } = await browser.ok('GET', 'agreement');
    expect(mustAgree).toBe(true);
    await browser.ok('POST', 'agreement', {
      agreed: true,
      seen: offer.seen,
      seenSetup: offer.seenSetup,
      terms: offer.versions.terms,
      privacy: offer.versions.privacy,
      refunds: offer.versions.refunds,
    });
    expect(await states()).toEqual(['on', 'on']);
    const { steps } = await browser.ok('GET', 'signup/setup');
    expect(steps.map((s: { dockId: string }) => s.dockId)).toEqual(['menu', 'qr']);
    expect(steps[0].questions).toEqual([
      {
        key: 'showClosed',
        prompt: 'Show closed ones?',
        type: 'boolean',
        value: true,
        answered: false,
      },
    ]);
    await browser.ok('PATCH', 'settings/menu', { showClosed: false });
    expect((await browser.ok('GET', 'signup/setup')).steps[0].questions[0].value).toBe(false);
    // A first outlet, once, so that a device can be named.
    const outlets = await withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query(`SELECT name FROM outlets WHERE tenant_id = $1`, [id])).rows,
    );
    expect(outlets).toEqual([{ name: 'Test Cafe' }]);
  });

  test('canAskAgain turns false once the maximum of five requests is reached', async () => {
    const email = address();
    const browser = await enter(email);
    for (let i = 0; i < 5; i++) {
      expect((await browser.ok('GET', 'signup')).canAskAgain).toBe(true);
      const body = ask();
      await browser.ok('POST', 'signup/request', body);
      await boss.ok('POST', `admin/requests/${body.id}/decline`, { reason: 'Not yet' });
    }
    expect((await browser.ok('GET', 'signup')).canAskAgain).toBe(false);
    await browser.refused('POST', 'signup/request', ask(), 'FORBIDDEN');
  });

  test('unauthenticated noise on a shared IP cannot exhaust a signed-in owner’s quota', async () => {
    const sharedIp = '10.9.9.1';
    const ownerBrowser = await enter(address(), 'signup', sharedIp);
    const noise = new Browser(sharedIp);
    for (let i = 0; i < 60; i++) {
      await noise.refused('POST', 'signup/request', ask(), 'UNAUTHORIZED');
    }
    await noise.refused('POST', 'signup/request', ask(), 'RATE_LIMITED');
    await ownerBrowser.ok('POST', 'signup/request', ask());
  });

  test('request and answer use separate per-user rate-limit buckets', async () => {
    const sharedIp = '10.9.9.2';
    const a = await enter(address(), 'signup', sharedIp);
    const b = await enter(address(), 'signup', sharedIp);
    const body = ask();
    for (let i = 0; i < 10; i++) {
      await a.ok('POST', 'signup/request', body);
    }
    await a.refused('POST', 'signup/request', body, 'RATE_LIMITED');
    // Another signed-in owner on the same IP has a separate bucket.
    await b.ok('POST', 'signup/request', ask());
    // Answer has its own prefix, separate from request.
    for (let i = 0; i < 10; i++) {
      await a.refused('POST', 'signup/answer', { question: 'Q', answer: 'A' }, 'CHANGED_MEANWHILE');
    }
    await a.refused('POST', 'signup/answer', { question: 'Q', answer: 'A' }, 'RATE_LIMITED');
  });

  test('rejects stale legal versions published mid-form and records confirmed ones', async () => {
    const email = address();
    const browser = await enter(email);
    expect(await browser.ok('GET', 'signup')).toMatchObject({
      termsVersion: '1',
      privacyVersion: '1',
    });
    // A newer terms version is published while the owner fills in the form.
    await boss.ok('POST', 'admin/site/terms', {
      body: 'Placeholder terms v2.',
      seen: 1,
      change: null,
    });
    termsVersion = '2';

    const stale = ask({ termsVersion: '1', privacyVersion: '1' });
    await browser.refused('POST', 'signup/request', stale, 'CHANGED_MEANWHILE');
    expect(await sql(`SELECT id FROM tenants WHERE id = $1`, [stale.id])).toEqual([]);
    expect(
      await sql(`SELECT tenant_id FROM signup_requests WHERE tenant_id = $1`, [stale.id]),
    ).toEqual([]);

    expect(await browser.ok('GET', 'signup')).toMatchObject({
      termsVersion: '2',
      privacyVersion: '1',
    });
    const fresh = ask({ termsVersion: '2', privacyVersion: '1' });
    await browser.ok('POST', 'signup/request', fresh);
    expect(
      await sql(`SELECT terms_version, privacy_version FROM signup_requests WHERE tenant_id = $1`, [
        fresh.id,
      ]),
    ).toEqual([{ terms_version: '2', privacy_version: '1' }]);

    // Retrying an already-saved request still replays idempotently after another publish.
    await boss.ok('POST', 'admin/site/privacy', {
      body: 'Placeholder privacy v2.',
      seen: 1,
      change: null,
    });
    privacyVersion = '2';
    await browser.ok('POST', 'signup/request', fresh);
  });

  test('the logs name nobody', () => {
    expect(logs.join('\n')).not.toMatch(/@example\.com|Marker|Asha/);
  });
});

describe('the agreement', () => {
  const AGREED = { agreed: true, refunds: null as number | null };
  const PLAN = [
    { dockId: 'menu', kind: 'paid', pricePaise: 300_00 },
    { dockId: 'qr', kind: 'trial', pricePaise: 200_00, days: 30 },
  ];
  const agreement = (browser: Browser) => browser.ok('GET', 'agreement');
  const yesTo = (
    offer: {
      seen: string;
      seenSetup: string | null;
      seenDeal: string | null;
      seenLegal: string | null;
      versions: Record<string, number | null>;
    },
    over = {},
  ) => ({
    ...AGREED,
    seen: offer.seen,
    seenSetup: offer.seenSetup,
    seenDeal: offer.seenDeal,
    seenLegal: offer.seenLegal ?? undefined,
    terms: offer.versions.terms,
    privacy: offer.versions.privacy,
    refunds: offer.versions.refunds,
    ...over,
  });
  async function opened(lines: object[] = PLAN) {
    const made = await owner({ dockIds: ['menu', 'qr'] });
    await boss.ok('POST', `admin/requests/${made.id}/approve`, { lines, seen: null });
    await made.browser.ok('POST', 'auth/select-tenant', { tenantId: made.id });
    return made;
  }
  const reprice = async (id: string, lines: object[]) => {
    const { seen } = await boss.ok('GET', `admin/restaurants/${id}`);
    await boss.ok('POST', `admin/restaurants/${id}/plan`, { lines, seen });
  };
  const billing = (id: string) => boss.ok('GET', `admin/restaurants/${id}/billing`);
  const due = async (id: string) => (await billing(id)).due;
  const file = async (browser: Browser, id: string) => {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/agreement/${id}/file`, {
      headers: {
        cookie: [...browser.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'cf-connecting-ip': browser.ip,
      },
    });
    return {
      status: res.status,
      type: res.headers.get('content-disposition'),
      text: await res.text(),
    };
  };

  test('is offered after approval, and nothing is due before the yes', async () => {
    const { browser, email, id } = await opened();
    const { offer, entries, signup } = await agreement(browser);
    expect(entries).toEqual([]);
    expect(signup).toMatchObject({ terms: Number(termsVersion), privacy: Number(privacyVersion) });
    expect(offer).toMatchObject({
      monthPaise: 300_00,
      afterTrialsPaise: 500_00,
      legal,
      deal: null,
      was: null,
      features: [
        { dock: 'menu', name: 'Menu', kind: 'paid', trialEndsAt: null },
        { dock: 'qr', name: 'QR ordering', kind: 'trial' },
      ],
    });
    // Owners are told the total, never the price of one feature.
    expect(JSON.stringify(offer.features)).not.toMatch(/paise|20000/i);
    expect(await due(id)).toBeNull();
    const agreements = () => boss.ok('GET', `admin/restaurants/${id}/agreements`);
    expect(await agreements()).toMatchObject({ waiting: { monthPaise: 300_00 }, entries: [] });

    const key = randomUUID();
    await browser.ok('POST', 'agreement', yesTo(offer), key);
    await browser.ok('POST', 'agreement', yesTo(offer), key);
    // Also from another screen at the same moment.
    await Promise.all([1, 2, 3].map(() => browser.ok('POST', 'agreement', yesTo(offer))));
    const after = await agreement(browser);
    expect(after.offer).toBeNull();
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toMatchObject({
      id: key,
      acceptedEmail: email,
      monthPaise: 300_00,
      afterTrialsPaise: 500_00,
      legal,
    });
    expect(await due(id)).toMatchObject({ months: 1, paise: 300_00 });
    const seen = await agreements();
    expect(seen).toMatchObject({ waiting: null, entries: [{ id: key, acceptedEmail: email }] });
    const logged = await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `SELECT record_id FROM activity_log WHERE tenant_id = $1 AND action = 'agreement.accepted'`,
        [id],
      ),
    );
    expect(logged.rows).toEqual([{ record_id: key }]);
  });

  test('two restaurants agree to and are charged their own price for the same feature', async () => {
    const at = (pricePaise: number) => opened([{ dockId: 'menu', kind: 'paid', pricePaise }]);
    const [a, b] = [await at(350_00), await at(725_00)];
    for (const [{ browser, id }, mine, other] of [
      [a, 350_00, 725_00],
      [b, 725_00, 350_00],
    ] as const) {
      const { offer } = await agreement(browser);
      expect(offer).toMatchObject({ monthPaise: mine });
      await browser.ok('POST', 'agreement', yesTo(offer));
      expect(await due(id)).toMatchObject({ paise: mine });
      const shown = [await agreement(browser), await browser.ok('GET', 'plan')];
      expect(shown[1]).toMatchObject({ monthPaise: mine });
      expect(JSON.stringify(shown)).not.toContain(String(other));
      for (const path of ['admin/prices', `admin/restaurants/${id}`]) {
        expect((await browser.send('GET', path)).status).toBeGreaterThanOrEqual(401);
      }
    }
    await reprice(a.id, [{ dockId: 'menu', kind: 'paid', pricePaise: 400_00 }]);
    expect((await agreement(a.browser)).offer).toMatchObject({ monthPaise: 400_00 });
    expect(await due(a.id)).toMatchObject({ paise: 350_00 });
    expect((await agreement(b.browser)).offer).toBeNull();
  });

  test('a new price is a new entry, and the old one counts until the yes', async () => {
    const { browser, id } = await opened([PLAN[0] as object]);
    const first = (await agreement(browser)).offer;
    await browser.ok('POST', 'agreement', yesTo(first));
    await reprice(id, [{ dockId: 'menu', kind: 'paid', pricePaise: 400_00 }]);
    const { offer } = await agreement(browser);
    expect(offer).toMatchObject({ monthPaise: 400_00, was: { monthPaise: 300_00 } });
    expect(await due(id)).toMatchObject({ paise: 300_00 });
    // Both the team and the owner see what counts now, and what waits.
    const waits = { monthPaise: 300_00, offeredPaise: 400_00 };
    expect(await billing(id)).toMatchObject(waits);
    expect(await browser.ok('GET', 'plan')).toMatchObject(waits);

    // Changed again while the owner was reading.
    await reprice(id, [{ dockId: 'menu', kind: 'paid', pricePaise: 450_00 }]);
    await browser.refused('POST', 'agreement', yesTo(offer), 'CHANGED_MEANWHILE');
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
    const { entries } = await agreement(browser);
    expect(entries.map((e: { monthPaise: number }) => e.monthPaise)).toEqual([450_00, 300_00]);
    const agreed = { monthPaise: 450_00, offeredPaise: null };
    expect(await billing(id)).toMatchObject(agreed);
    expect(await browser.ok('GET', 'plan')).toMatchObject(agreed);
    // A lower price needs no yes to count.
    await reprice(id, [{ dockId: 'menu', kind: 'paid', pricePaise: 200_00 }]);
    const lower = { monthPaise: 200_00, offeredPaise: null };
    expect(await billing(id)).toMatchObject({ ...lower, due: { paise: 200_00 } });
    expect(await browser.ok('GET', 'plan')).toMatchObject(lower);
    // A late repeat of the first yes, under another id, is refused and adds nothing.
    await browser.refused('POST', 'agreement', yesTo(first), 'CHANGED_MEANWHILE');
    expect((await agreement(browser)).entries).toHaveLength(2);
  });

  describe('with a setup cost', () => {
    const LINES = [PLAN[0] as object];
    const setSetup = async (id: string, pricePaise: number) => {
      const { seen, setup } = await boss.ok('GET', `admin/restaurants/${id}`);
      await boss.ok('POST', `admin/restaurants/${id}/plan`, {
        lines: LINES,
        seen,
        setup: { pricePaise, seen: setup.seen },
      });
    };
    async function openedWith(pricePaise: number) {
      const made = await owner({ dockIds: ['menu'] });
      await boss.ok('POST', `admin/requests/${made.id}/approve`, {
        lines: LINES,
        seen: null,
        setup: { pricePaise, seen: null },
      });
      await made.browser.ok('POST', 'auth/select-tenant', { tenantId: made.id });
      return made;
    }
    const pay = (id: string, body: object) =>
      boss.ok('POST', `admin/restaurants/${id}/payments`, {
        paidOn: dayInIndia(Date.now()),
        reference: randomUUID(),
        ...body,
      });

    test('it is agreed to, due and paid once, and a later price does not bring it back', async () => {
      const { browser, id } = await openedWith(5000_00);
      const { offer } = await agreement(browser);
      expect(offer).toMatchObject({ setupPaise: 5000_00, monthPaise: 300_00, was: null });
      expect(await billing(id)).toMatchObject({
        due: null,
        setup: { paise: 0, paidPaise: 0, offeredPaise: 5000_00 },
      });
      // A yes to a page that did not show it is no yes.
      await browser.refused(
        'POST',
        'agreement',
        yesTo(offer, { seenSetup: null }),
        'CHANGED_MEANWHILE',
      );
      await browser.ok('POST', 'agreement', yesTo(offer));
      const owed = { months: 1, paise: 5300_00, setupPaise: 5000_00 };
      expect(await due(id)).toMatchObject(owed);
      const [entry] = (await agreement(browser)).entries;
      expect(entry).toMatchObject({ setupPaise: 5000_00, monthPaise: 300_00 });
      expect((await file(browser, entry.id)).text).toContain('₹5,000 once, for the setup.');

      const from = dayInIndia(Date.now());
      await pay(id, { amountPaise: 5300_00, setupPaise: 5000_00, from, to: addDays(from, 27) });
      expect(await billing(id)).toMatchObject({
        due: null,
        setup: { paise: 5000_00, paidPaise: 5000_00, offeredPaise: null },
      });
      expect(await browser.ok('GET', 'plan')).toMatchObject({
        due: null,
        setup: { paise: 5000_00, paidPaise: 5000_00 },
      });

      await reprice(id, [{ dockId: 'menu', kind: 'paid', pricePaise: 400_00 }]);
      const next = (await agreement(browser)).offer;
      expect(next).toMatchObject({
        setupPaise: 5000_00,
        setupPaidPaise: 5000_00,
        was: { setupPaise: 5000_00 },
      });
      await browser.ok('POST', 'agreement', yesTo(next));
      expect(await billing(id)).toMatchObject({ due: null, setup: { paidPaise: 5000_00 } });
    });

    test('a price agreed to before stays as it is until a yes to the new cost', async () => {
      const { browser, id } = await opened(LINES);
      await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
      const [before] = (await agreement(browser)).entries;
      expect(before.setupPaise).toBe(0);
      await setSetup(id, 2000_00);
      expect(await due(id)).toMatchObject({ paise: 300_00, setupPaise: 0 });
      const { offer, entries } = await agreement(browser);
      expect(entries).toEqual([before]);
      expect(offer).toMatchObject({ setupPaise: 2000_00, was: { setupPaise: 0 } });
      expect(await boss.ok('GET', `admin/restaurants/${id}/agreements`)).toMatchObject({
        waiting: { setupPaise: 2000_00 },
      });

      // Changed again while the owner was reading.
      await setSetup(id, 3000_00);
      await browser.refused('POST', 'agreement', yesTo(offer), 'CHANGED_MEANWHILE');
      await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
      expect(await due(id)).toMatchObject({ paise: 3300_00, setupPaise: 3000_00 });
      // Less needs no yes.
      await setSetup(id, 1000_00);
      expect(await due(id)).toMatchObject({ paise: 1300_00, setupPaise: 1000_00 });
      await setSetup(id, 0);
      expect(await due(id)).toMatchObject({ paise: 300_00, setupPaise: 0 });
    });

    test('a cost that was taken away and set again is asked for as new', async () => {
      const { browser, id } = await openedWith(5000_00);
      await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
      await setSetup(id, 0);
      expect(await due(id)).toMatchObject({ setupPaise: 0 });
      await setSetup(id, 5000_00);
      const { offer } = await agreement(browser);
      expect(offer).toMatchObject({ setupPaise: 5000_00, setupPaidPaise: 0 });
      expect(offer.was.setupPaise).toBe(0);
      expect(await due(id)).toMatchObject({ setupPaise: 0 });
      await browser.ok('POST', 'agreement', yesTo(offer));
      expect(await due(id)).toMatchObject({ setupPaise: 5000_00 });
    });

    test('one restaurant’s cost is not another’s, and the database takes only the true one', async () => {
      const a = await openedWith(5000_00);
      const b = await openedWith(100_00);
      const theirs = (await agreement(b.browser)).offer;
      const mine = (await agreement(a.browser)).offer;
      expect([mine.setupPaise, theirs.setupPaise]).toEqual([5000_00, 100_00]);
      await a.browser.refused(
        'POST',
        'agreement',
        yesTo(mine, { seenSetup: theirs.seenSetup }),
        'CHANGED_MEANWHILE',
      );
      await a.browser.ok('POST', 'agreement', yesTo(mine));
      expect(await due(b.id)).toBeNull();
      expect((await billing(b.id)).setup).toMatchObject({ paise: 0, offeredPaise: 100_00 });

      const [user] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [a.email]);
      const visible = await withClient(cluster.url('flicker_auth', 'control'), async (c) => {
        await c.query(`SELECT set_config('app.user_id', $1, false)`, [user.id]);
        await expect(c.query(`SELECT set_by FROM tenant_setup_prices`)).rejects.toMatchObject({
          code: '42501',
        });
        return (await c.query(`SELECT tenant_id FROM tenant_setup_prices`)).rows;
      });
      expect(visible).toEqual([{ tenant_id: a.id }]);
      const copy = (over: string) =>
        sql(
          `INSERT INTO tenant_agreements SELECT (jsonb_populate_record(a, jsonb_build_object('id', gen_random_uuid()) || $2)).*
             FROM tenant_agreements a WHERE tenant_id = $1`,
          [a.id, over],
        );
      for (const wrong of [{ setup_paise: 1 }, { setup_id: null, setup_paise: 0 }]) {
        await expect(copy(JSON.stringify(wrong)), JSON.stringify(wrong)).rejects.toMatchObject({
          code: '40001',
        });
      }
    });
  });

  test('a lower price saved at the moment of the yes is the one that counts', async () => {
    const { browser, id } = await opened([PLAN[0] as object]);
    const { offer } = await agreement(browser);
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      // Saved before the yes and not yet to be seen by it.
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by)
         SELECT tenant_id, $2, dock_id, kind, 20000, set_by FROM tenant_prices WHERE tenant_id = $1`,
        [id, randomUUID()],
      );
      await browser.ok('POST', 'agreement', yesTo(offer));
      await c.query('COMMIT');
    });
    const counts = { monthPaise: 200_00, offeredPaise: null, due: { paise: 200_00 } };
    expect(await billing(id)).toMatchObject(counts);
    // The owner is still asked, and a yes to it changes nothing.
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
    expect(await billing(id)).toMatchObject(counts);
  });

  test('keeps the words as they were, in the page, the file and the email', async () => {
    const page = await boss.ok('GET', 'admin/site/terms');
    const seen = page.versions[0].number;
    await boss.ok('POST', 'admin/site/terms', { body: '## One\n\nOld words.', seen, change: null });
    await boss.ok('POST', 'admin/site/refunds', { body: 'Refund words.', seen: 0 });
    await boss.ok('POST', 'admin/site/business', { body: 'Sample Seller, Pune', seen: 0 });
    termsVersion = String(seen + 1);
    const { browser, email } = await opened();
    const { offer } = await agreement(browser);
    expect(offer.versions).toMatchObject({ terms: seen + 1, refunds: 1, business: 1 });
    await boss.ok('POST', 'admin/site/terms', { body: 'New words.', seen: seen + 1, change: null });
    termsVersion = String(seen + 2);
    await browser.refused('POST', 'agreement', yesTo(offer), 'CHANGED_MEANWHILE');
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
    await boss.ok('POST', 'admin/site/terms', {
      body: 'Newest words.',
      seen: seen + 2,
      change: null,
    });
    termsVersion = String(seen + 3);

    const [entry] = (await agreement(browser)).entries;
    expect(entry.versions).toEqual({
      terms: seen + 2,
      privacy: expect.any(Number),
      refunds: 1,
      business: 1,
    });
    const text = await browser.ok('GET', `agreement/texts/terms/${entry.versions.terms}`);
    expect(text.blocks).toEqual([{ type: 'text', parts: ['New words.'] }]);
    await browser.refused('GET', 'agreement/texts/business/1', undefined, 'NOT_FOUND');
    await browser.refused('GET', 'agreement/texts/terms/999', undefined, 'NOT_FOUND');

    // Later legal details do not change it either.
    await browser.ok('PUT', 'legal', { ...legal, legalName: 'Later Name' });
    const saved = await file(browser, entry.id);
    expect(saved.type).toMatch(/^attachment; filename="agreement-\d{4}-\d\d-\d\d\.txt"$/);
    for (const words of [
      'New words.',
      'Refund words.',
      'Sample Seller, Pune',
      'Sample Foods',
      email,
      '₹300 a month',
      '₹500 a month',
      'QR ordering, free trial until',
    ]) {
      expect(saved.text).toContain(words);
    }
    expect(saved.text).not.toMatch(/Old words|Newest words|Later Name/);

    const before = mailTo(email).length;
    await browser.ok('POST', `agreement/${entry.id}/email`);
    const mail = mailTo(email).slice(before);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.subject).toBe('Sample Name: your agreement');
    expect(mail[0]?.text).toContain('New words.');
    for (let i = 0; i < 4; i++) await browser.ok('POST', `agreement/${entry.id}/email`);
    await browser.refused('POST', `agreement/${entry.id}/email`, undefined, 'RATE_LIMITED');
  });

  test('is asked again when the terms change, and must be given from the day they start', async () => {
    const made = await opened();
    const { browser, id } = made;
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
    const publish = async (change: object | null, body: string) => {
      const { versions } = await boss.ok('GET', 'admin/site/terms');
      const seen = versions[0].number;
      await boss.ok('POST', 'admin/site/terms', { body, seen, change });
      termsVersion = String(seen + 1);
      return seen + 1;
    };
    const waitsFor = async () =>
      (await boss.ok('GET', 'admin/site/terms')).notAgreed.map((r: { id: string }) => r.id);

    // A correction asks for nothing.
    await publish(null, 'Corrected words.');
    expect(await agreement(browser)).toMatchObject({ offer: null, mustAgree: false });
    expect(await waitsFor()).not.toContain(id);

    const startsOn = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const number = await publish({ startsOn, what: 'We may change prices once a year.' }, 'Newer.');
    // A later correction does not hide that something changed.
    const newest = await publish(null, 'Newer, corrected.');
    const asked = await agreement(browser);
    expect(asked).toMatchObject({
      mustAgree: false,
      offer: {
        newPrice: false,
        texts: [{ page: 'terms', number, startsOn, what: 'We may change prices once a year.' }],
        versions: { terms: newest },
      },
    });
    expect(await waitsFor()).toContain(id);
    expect((await boss.ok('GET', `admin/restaurants/${id}/agreements`)).texts).toMatchObject([
      { page: 'terms', number },
    ]);

    // From that day the owner must answer. The staff go on in the meantime.
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(`SET session_replication_role = replica`);
      await c.query(`UPDATE site_versions SET asks_from = now() WHERE asks_from IS NOT NULL`);
    });
    expect((await agreement(browser)).mustAgree).toBe(true);
    const { docks } = await browser.ok('GET', 'docks/switches');
    expect(docks[0].state).toBe('on');

    // The same price, and still a yes of its own. Twice is once.
    await browser.ok('POST', 'agreement', yesTo(asked.offer));
    await browser.ok('POST', 'agreement', yesTo(asked.offer));
    const after = await agreement(browser);
    expect(after).toMatchObject({ offer: null, mustAgree: false });
    expect(after.entries).toHaveLength(2);
    expect(after.entries[0].versions.terms).toBe(newest);
    expect(await waitsFor()).not.toContain(id);
    expect(await billing(id)).toMatchObject({ monthPaise: 300_00 });
  });

  test('has what the team filled in while approving, and the owner only reads and agrees', async () => {
    const { browser, id } = await owner({ dockIds: ['menu'] });
    const form = {
      legalName: 'Sample Foods and Sons',
      address: '2 Sample Road, Pune 411001',
      gstin: null,
      fssai: '',
      signatory: 'Asha Sample',
      notes: 'The first month is half price.\nWe bring the printer.',
    };
    const send = (agreement: object) =>
      boss.send('POST', `admin/requests/${id}/approve`, {
        lines: [{ dockId: 'menu', kind: 'paid', pricePaise: 300_00 }],
        seen: null,
        agreement,
      });
    for (const wrong of [{ signatory: ' ' }, { legalName: '' }, { notes: 'x'.repeat(2001) }]) {
      expect((await send({ ...form, ...wrong })).status).toBe(400);
    }
    expect((await send(form)).status).toBe(200);
    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    const { offer, mustAgree } = await agreement(browser);
    expect(mustAgree).toBe(true);
    const { signatory, notes, ...details } = form;
    expect(offer).toMatchObject({ legal: { ...details, fssai: null }, deal: { signatory, notes } });

    // Nobody agrees to words that were not on the screen.
    await browser.refused(
      'POST',
      'agreement',
      yesTo(offer, { seenDeal: null }),
      'CHANGED_MEANWHILE',
    );
    await browser.refused(
      'POST',
      'agreement',
      yesTo(offer, { seenLegal: randomUUID() }),
      'CHANGED_MEANWHILE',
    );
    await browser.ok('POST', 'agreement', yesTo(offer));
    const { offer: none, entries } = await agreement(browser);
    expect(none).toBeNull();
    expect(entries).toMatchObject([{ deal: { signatory, notes }, legal: { gstin: null } }]);
    const { text } = await file(browser, entries[0].id);
    expect(text).toContain('Agreed for the restaurant by: Asha Sample');
    expect(text).toContain('We bring the printer.');
    expect(await boss.ok('GET', `admin/restaurants/${id}/agreements`)).toMatchObject({
      waiting: null,
      entries: [{ signatory, notes }],
    });

    // Another restaurant's words stay its own, and nobody can change them.
    const other = await opened();
    expect((await agreement(other.browser)).offer.deal).toBeNull();
    const [user] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [other.email]);
    await withClient(cluster.url('flicker_auth', 'control'), async (c) => {
      await c.query(`SELECT set_config('app.user_id', $1, false)`, [user.id]);
      expect((await c.query('SELECT id FROM tenant_deals')).rows).toEqual([]);
      await expect(c.query('SELECT set_by FROM tenant_deals')).rejects.toMatchObject({
        code: '42501',
      });
    });
    for (const change of [`UPDATE tenant_deals SET notes = 'x'`, 'DELETE FROM tenant_deals']) {
      await expect(sql(change)).rejects.toMatchObject({ code: '42501' });
    }
  });

  test('is one owner’s own, and never another’s or a team member’s to give', async () => {
    const a = await opened();
    const b = await opened();
    await a.browser.ok('POST', 'agreement', yesTo((await agreement(a.browser)).offer));
    const [entry] = (await agreement(a.browser)).entries;
    expect((await agreement(b.browser)).entries).toEqual([]);
    expect((await file(b.browser, entry.id)).status).toBe(404);
    await b.browser.refused('POST', `agreement/${entry.id}/email`, undefined, 'NOT_FOUND');
    // What is on another's sheet cannot be agreed to.
    const theirs = (await agreement(b.browser)).offer;
    await a.browser.refused('POST', 'agreement', yesTo(theirs), 'CHANGED_MEANWHILE');
    await boss.refused('GET', 'agreement', undefined, 'UNAUTHORIZED');
    await boss.refused('POST', 'agreement', yesTo(theirs), 'UNAUTHORIZED');
    await new Browser().refused('GET', 'agreement', undefined, 'UNAUTHORIZED');
    await b.browser.refused(
      'POST',
      'agreement',
      yesTo(theirs, { agreed: false }),
      'VALIDATION_FAILED',
    );
  });

  test('is refused to everyone who signs in with a PIN, the owner included', async () => {
    const { browser } = await opened();
    const { offer } = await agreement(browser);
    await browser.ok('POST', 'agreement', yesTo(offer));
    const { entries } = await agreement(browser);
    await browser.ok('GET', 'signup/setup');
    const { outlets } = await browser.ok('GET', 'outlets');
    const outletId = outlets[0].id;
    const people: string[] = [];
    for (const role of ['owner', 'manager', 'cashier', 'waiter']) {
      const staffId = randomUUID();
      await browser.ok('POST', 'staff', { id: staffId, name: role, role, pin: '7261' });
      people.push(staffId);
    }
    await browser.ok('POST', 'devices', { id: randomUUID(), name: 'Till', outletId });
    for (const staffId of people) {
      await browser.ok('POST', 'staff-session', { staffId, pin: '7261' });
      await browser.refused('GET', 'agreement', undefined, 'FORBIDDEN');
      await browser.refused('GET', 'agreement/texts/terms/1', undefined, 'FORBIDDEN');
      await browser.refused('POST', 'agreement', yesTo(offer), 'FORBIDDEN');
      await browser.refused('POST', `agreement/${entries[0].id}/email`, undefined, 'FORBIDDEN');
      expect((await file(browser, entries[0].id)).status).toBe(403);
    }
  });

  test('needs the legal details first, for a restaurant from before them', async () => {
    const { browser, id } = await opened();
    // As it was before: the rule that keeps the rows is lifted by hand for this one.
    await sql(`ALTER TABLE tenant_legal DISABLE TRIGGER no_change`);
    await sql(`DELETE FROM tenant_legal WHERE tenant_id = $1`, [id]);
    await sql(`ALTER TABLE tenant_legal ENABLE TRIGGER no_change`);
    const { offer } = await agreement(browser);
    expect(offer.legal).toBeNull();
    await browser.refused('POST', 'agreement', yesTo(offer), 'VALIDATION_FAILED');
    await browser.ok('PUT', 'legal', legal);
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
  });

  test('the database keeps every entry and takes only a true one', async () => {
    const a = await opened();
    const b = await opened();
    const { offer } = await agreement(a.browser);
    const [user] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [a.email]);
    const add = (
      over: Record<string, unknown> = {},
      role: 'flicker_auth' | 'flicker_app' | 'flicker_admin' = 'flicker_auth',
      tenantId = '',
    ) =>
      withClient(cluster.url(role, 'control'), async (c) => {
        await c.query(`SELECT set_config('app.user_id', $1, false)`, [user.id]);
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
        const [l] = await sql(`SELECT id FROM tenant_legal WHERE tenant_id = $1`, [a.id]);
        const row = {
          tenant_id: a.id,
          id: randomUUID(),
          accepted_by: user.id,
          accepted_email: a.email,
          price_id: offer.seen,
          features: JSON.stringify(offer.features),
          month_paise: 300_00,
          after_trials_paise: 500_00,
          terms_version: offer.versions.terms,
          privacy_version: offer.versions.privacy,
          refunds_version: offer.versions.refunds,
          business_version: offer.versions.business,
          legal_id: l.id,
          ...over,
        };
        const keys = Object.keys(row);
        await c.query(
          `INSERT INTO tenant_agreements (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(row),
        );
        return (await c.query(`SELECT DISTINCT tenant_id FROM tenant_agreements`)).rows;
      });
    const featuresWith = (over: object) =>
      JSON.stringify(
        offer.features.map((f: object, i: number) => (i === 0 ? { ...f, ...over } : f)),
      );
    for (const wrong of [
      { month_paise: 1 },
      { after_trials_paise: 600_00 },
      { features: '[]' },
      { features: featuresWith({ kind: 'free' }) },
      { features: featuresWith({ kind: undefined }) },
      { terms_version: 1 },
      { privacy_version: 99 },
      { price_id: randomUUID() },
      { legal_id: randomUUID() },
    ]) {
      await expect(add(wrong), JSON.stringify(wrong)).rejects.toMatchObject({ code: '40001' });
    }
    const [other] = await sql(`SELECT id FROM auth_users WHERE email = $1`, [b.email]);
    for (const name of [undefined, null, 7, ' ', 'x'.repeat(81)]) {
      const nameless = add({ features: featuresWith({ name }) });
      await expect(nameless, String(name)).rejects.toMatchObject({ code: '23514' });
    }
    await expect(add({ accepted_by: other.id })).rejects.toMatchObject({ code: '42501' });
    // Nor with the restaurant set as well, as the features do.
    const both = add({ accepted_by: other.id }, 'flicker_auth', a.id);
    await expect(both).rejects.toMatchObject({ code: '42501' });
    await expect(add({ tenant_id: b.id })).rejects.toThrow();
    await expect(add({}, 'flicker_app')).rejects.toMatchObject({ code: '42501' });
    await expect(add({}, 'flicker_admin')).rejects.toMatchObject({ code: '42501' });
    expect(await add()).toEqual([{ tenant_id: a.id }]);

    // Not even the owner of the tables can rewrite what was agreed, or with whom.
    for (const change of [
      `UPDATE tenant_agreements SET month_paise = 0`,
      `DELETE FROM tenant_agreements`,
      `TRUNCATE tenant_agreements`,
      `UPDATE tenant_legal SET legal_name = 'X'`,
      `DELETE FROM tenant_legal WHERE tenant_id = '${a.id}'`,
      `TRUNCATE tenant_legal CASCADE`,
    ]) {
      await expect(sql(change), change).rejects.toMatchObject({ code: '42501' });
    }
    await sql(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [a.id]);
    await expect(add()).rejects.toMatchObject({ code: '42501' });
    // Closed: an agreement keeps the details it names; those nobody agreed under may be erased.
    await sql(`UPDATE tenants SET status = 'closed' WHERE id = ANY($1)`, [[a.id, b.id]]);
    await expect(
      sql(`DELETE FROM tenant_legal WHERE tenant_id = $1`, [a.id]),
    ).rejects.toMatchObject({ code: '23503' });
    await sql(`DELETE FROM tenant_legal WHERE tenant_id = $1`, [b.id]);
  });

  test('holds no price of one feature, because the owner’s download has every column', async () => {
    const { browser } = await opened();
    await browser.ok('POST', 'agreement', yesTo((await agreement(browser)).offer));
    const columns = await sql(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'tenant_agreements'`,
    );
    // The download holds every column, so none may be the price of one feature.
    expect(
      columns
        .map((c) => c.column_name)
        .filter((n: string) => n.includes('paise'))
        .sort(),
    ).toEqual(['after_trials_paise', 'month_paise', 'setup_paise']);
  });
});

describe('what the database itself refuses flicker_auth', () => {
  async function as(userId: string, text: string, values: unknown[]) {
    return withClient(cluster.url('flicker_auth', 'control'), async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
        return await c.query(text, values);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  }
  const userOf = async (email: string) =>
    ((await sql(`SELECT id FROM auth_users WHERE email = $1`, [email]))[0] as { id: string }).id;

  test('joining, changing or making what is not one’s own', async () => {
    const a = await owner();
    const b = await owner();
    const me = await userOf(a.email);
    const other = await userOf(b.email);
    const refused = async (text: string, values: unknown[]) =>
      expect(as(me, text, values)).rejects.toMatchObject({ code: '42501' });
    const join = `INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`;
    await refused(join, [b.id, me]);
    await refused(`INSERT INTO tenants (id, name, created_by) VALUES ($1, 'X', $2)`, [
      randomUUID(),
      other,
    ]);
    await refused(
      `INSERT INTO tenants (id, name, status, created_by) VALUES ($1, 'X', 'active', $2)`,
      [randomUUID(), me],
    );
    await refused(`UPDATE tenants SET status = 'active' WHERE id = $1`, [a.id]);
    await refused(`UPDATE signup_requests SET state = 'approved' WHERE tenant_id = $1`, [a.id]);
    // Even with membership, signup_requests cannot be inserted for another's or non-pending tenant.
    const notMinePending = randomUUID();
    const mineActive = randomUUID();
    const thirdUser = randomUUID();
    await sql(
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
       VALUES ($1, $2, true, 'Third', 'owner')`,
      [thirdUser, address()],
    );
    await sql(
      `INSERT INTO tenants (id, name, status, created_by) VALUES ($1, 'Other', 'pending', $2)`,
      [notMinePending, thirdUser],
    );
    await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
      notMinePending,
      me,
    ]);
    await sql(
      `INSERT INTO tenants (id, name, status, created_by) VALUES ($1, 'Live', 'active', $2)`,
      [mineActive, me],
    );
    await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [mineActive, me]);
    const askSql = `INSERT INTO signup_requests (tenant_id, contact_name, contact_email, business_type, dock_ids)
                    VALUES ($1, 'X', $2, 'cafe', ARRAY['menu'])`;
    await refused(askSql, [notMinePending, a.email]);
    await refused(askSql, [mineActive, a.email]);
    const others = await as(me, `SELECT tenant_id FROM signup_requests`, []);
    expect(others.rows).toEqual([{ tenant_id: a.id }]);
    const answered = await as(me, `UPDATE signup_requests SET answer = 'x'`, []);
    expect(answered.rowCount).toBe(0);
  });
});
