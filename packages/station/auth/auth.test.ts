import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createStationApp } from '../src/app';
import { createLogger } from '../src/logger';
import {
  assertHostSetCookieHeader,
  AUTH_COOKIE_NAMES,
  buildSessionSetCookieHeader,
} from './cookies';
import { createBrevoEmailAdapter, createTestEmailAdapter, type EmailAdapter } from './email';
import { AUTH_SKIP_RECORD_ID_ROUTES, KNOWN_BETTER_AUTH_ENDPOINTS } from './manifest';
import { createAuthService, getAuthSession, type AuthService } from './service';
import { computeTotpStep, decodeBase32, generateTotpCode } from './totp';

const cluster = testDatabases();
const ALLOWED_ORIGIN = 'https://app.flicker.example.com';
const OTHER_ORIGIN = 'https://evil.example.com';
const TEST_SIGNING_VALUE = 'unit-test-placeholder-only-value-not-real';

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const TENANT_CLOSED = randomUUID();
const TENANT_PENDING = randomUUID();
const TENANT_EPHEMERAL = randomUUID();
const OWNER_ID = randomUUID();
const OWNER_OPTIN_ID = randomUUID();
const OWNER_PROMOTE_ID = randomUUID();
const OWNER_TENANT_ID = randomUUID();
const OWNER_MULTI_SESSION_ID = randomUUID();
const ADMIN_ID = randomUUID();
const LOCK_USER_ID = randomUUID();
const RACE_USER_ID = randomUUID();
const SIGNOUT_RACE_USER_ID = randomUUID();

const OWNER_EMAIL = 'owner@example.com';
const OWNER_OPTIN_EMAIL = 'owner-optin@example.com';
const OWNER_PROMOTE_EMAIL = 'owner-promote@example.com';
const OWNER_TENANT_EMAIL = 'owner-tenant@example.com';
const OWNER_MULTI_SESSION_EMAIL = 'owner-multi@example.com';
const ADMIN_EMAIL = 'admin@example.com';
const LOCK_EMAIL = 'lockout@example.com';
const RACE_EMAIL = 'race@example.com';
const SIGNOUT_RACE_EMAIL = 'signout-race@example.com';
const UNKNOWN_EMAIL = 'unknown-marker-91827@example.com';

const activeServices: AuthService[] = [];

beforeAll(async () => {
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(
      `INSERT INTO tenants (id, name, status)
       VALUES ($1, 'Cafe Alpha', 'active'),
              ($2, 'Cafe Beta', 'active'),
              ($3, 'Cafe Closed', 'closed'),
              ($4, 'Cafe Pending', 'pending'),
              ($5, 'Cafe Ephemeral', 'active')`,
      [TENANT_A, TENANT_B, TENANT_CLOSED, TENANT_PENDING, TENANT_EPHEMERAL],
    );
    await c.query(
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind, two_factor_enabled)
       VALUES ($1, $10, true, 'Owner Alpha', 'owner', false),
              ($2, $11, true, 'Owner OptIn', 'owner', false),
              ($3, $12, true, 'Admin One', 'admin', false),
              ($4, $13, true, 'Lock User', 'admin', false),
              ($5, $14, true, 'Promote Owner', 'owner', false),
              ($6, $15, true, 'Tenant Owner', 'owner', false),
              ($7, $16, true, 'Multi Owner', 'owner', false),
              ($8, $17, true, 'Race User', 'admin', false),
              ($9, $18, true, 'Signout Race', 'admin', false)`,
      [
        OWNER_ID,
        OWNER_OPTIN_ID,
        ADMIN_ID,
        LOCK_USER_ID,
        OWNER_PROMOTE_ID,
        OWNER_TENANT_ID,
        OWNER_MULTI_SESSION_ID,
        RACE_USER_ID,
        SIGNOUT_RACE_USER_ID,
        OWNER_EMAIL,
        OWNER_OPTIN_EMAIL,
        ADMIN_EMAIL,
        LOCK_EMAIL,
        OWNER_PROMOTE_EMAIL,
        OWNER_TENANT_EMAIL,
        OWNER_MULTI_SESSION_EMAIL,
        RACE_EMAIL,
        SIGNOUT_RACE_EMAIL,
      ],
    );
    await c.query(
      `INSERT INTO tenant_members (tenant_id, user_id)
       VALUES ($1, $2),
              ($1, $3),
              ($1, $4),
              ($1, $5),
              ($1, $6),
              ($1, $7),
              ($8, $6),
              ($9, $6),
              ($10, $6)`,
      [
        TENANT_A,
        OWNER_ID,
        OWNER_OPTIN_ID,
        LOCK_USER_ID,
        OWNER_PROMOTE_ID,
        OWNER_TENANT_ID,
        OWNER_MULTI_SESSION_ID,
        TENANT_CLOSED,
        TENANT_PENDING,
        TENANT_EPHEMERAL,
      ],
    );
  });
});

afterEach(async () => {
  while (activeServices.length > 0) {
    const svc = activeServices.pop();
    if (svc !== undefined) await svc.close();
  }
});

function createHarness(overrides?: {
  dataDb?: Database;
  emailAdapter?: EmailAdapter;
  now?: () => number;
  twoFactorMaxFailedAttempts?: number;
  twoFactorLockoutSeconds?: number;
  otpSendIpLimit?: number;
  otpSendEmailLimit?: number;
  otpVerifyIpLimit?: number;
  otpVerifyEmailLimit?: number;
  totpConfirmIpLimit?: number;
  totpVerifyIpLimit?: number;
  signupDayTotal?: number;
  issuer?: string;
}) {
  const logs: string[] = [];
  const logger = createLogger({ write: (line) => logs.push(line) });
  const emailAdapter = overrides?.emailAdapter ?? createTestEmailAdapter();
  const auth = createAuthService({
    authDatabaseUrl: cluster.url('flicker_auth', 'control'),
    secret: TEST_SIGNING_VALUE,
    baseUrl: ALLOWED_ORIGIN,
    trustedOrigins: [ALLOWED_ORIGIN],
    emailAdapter,
    logger,
    ...(overrides?.dataDb !== undefined ? { dataDb: overrides.dataDb } : {}),
    ...(overrides?.now !== undefined ? { now: overrides.now } : {}),
    ...(overrides?.issuer !== undefined ? { issuer: overrides.issuer } : {}),
    ...(overrides?.twoFactorMaxFailedAttempts !== undefined
      ? { twoFactorMaxFailedAttempts: overrides.twoFactorMaxFailedAttempts }
      : {}),
    ...(overrides?.twoFactorLockoutSeconds !== undefined
      ? { twoFactorLockoutSeconds: overrides.twoFactorLockoutSeconds }
      : {}),
    rateLimits: {
      otpSendIp: { limit: overrides?.otpSendIpLimit ?? 50, windowMs: 60_000 },
      otpSendEmail: { limit: overrides?.otpSendEmailLimit ?? 50, windowMs: 60_000 },
      otpVerifyIp: { limit: overrides?.otpVerifyIpLimit ?? 50, windowMs: 60_000 },
      otpVerifyEmail: { limit: overrides?.otpVerifyEmailLimit ?? 50, windowMs: 60_000 },
      totpSetupIp: { limit: 50, windowMs: 60_000 },
      totpConfirmIp: { limit: overrides?.totpConfirmIpLimit ?? 50, windowMs: 60_000 },
      totpVerifyIp: { limit: overrides?.totpVerifyIpLimit ?? 50, windowMs: 60_000 },
      recoveryCodesIp: { limit: 50, windowMs: 60_000 },
      selectTenantIp: { limit: 50, windowMs: 60_000 },
      signOutIp: { limit: 50, windowMs: 60_000 },
      ...(overrides?.signupDayTotal !== undefined
        ? { signupSendAll: { limit: overrides.signupDayTotal } }
        : {}),
    },
  });
  activeServices.push(auth);

  const app = createStationApp({
    allowedOrigins: [ALLOWED_ORIGIN],
    logger,
    skipRecordIdRoutes: AUTH_SKIP_RECORD_ID_ROUTES,
    ...(overrides?.now !== undefined ? { now: overrides.now } : {}),
  });
  auth.mount(app);
  app.get('/api/protected', auth.requireAuthSession, (c) => {
    const session = getAuthSession(c);
    return c.json({ ok: true, userId: session?.userId, activeTenantId: session?.activeTenantId });
  });

  return { app, auth, logs, emailAdapter };
}

function postJson(
  app: ReturnType<typeof createStationApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: 'POST',
    headers: {
      origin: ALLOWED_ORIGIN,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function extractOtp(text: string): string {
  const match = /\b(\d{6})\b/.exec(text);
  if (match?.[1] === undefined) throw new Error('OTP code missing from test email');
  return match[1];
}

function extractSecretFromTotpUri(totpURI: string): Uint8Array {
  const parsed = new URL(totpURI);
  const raw = parsed.searchParams.get('secret');
  if (raw === null) throw new Error('secret missing from totpURI');
  return decodeBase32(raw);
}

function readVerifiedCookiePair(res: Response): string {
  const setCookies = res.headers.getSetCookie();
  expect(setCookies.length).toBeGreaterThan(0);
  for (const header of setCookies) {
    assertHostSetCookieHeader(header);
  }
  const sessionCookie = setCookies.find((h) => h.startsWith(`${AUTH_COOKIE_NAMES.sessionToken}=`));
  if (sessionCookie === undefined) throw new Error('session cookie missing');
  return sessionCookie.split(';', 1)[0] ?? '';
}

/** The session's own token in a cookie, without the signature. */
const tokenOf = (cookie: string) =>
  decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).split('.')[0] ?? '';

async function signInWithOtp(
  harness: ReturnType<typeof createHarness>,
  email: string,
  headers: Record<string, string> = {},
) {
  const sendRes = await postJson(harness.app, '/api/auth/email-otp/send', { email }, headers);
  expect(sendRes.status).toBe(200);
  await harness.auth.flushBackgroundTasks();
  const adapter = harness.emailAdapter as ReturnType<typeof createTestEmailAdapter>;
  const otp = extractOtp(adapter.lastFor(email)?.text ?? '');
  const verifyRes = await postJson(
    harness.app,
    '/api/auth/email-otp/verify',
    { email, otp },
    headers,
  );
  return { verifyRes, otp };
}

describe('sign-in security invariants', () => {
  test('Better Auth API manifest matches installed version exactly (L-068)', () => {
    const { auth } = createHarness();
    expect(auth.listBetterAuthApiKeys()).toEqual([...KNOWN_BETTER_AUTH_ENDPOINTS].sort());
  });

  test('blocks unallowlisted /api/auth/* routes with 404 (L-068)', async () => {
    const { app } = createHarness();
    const recordHeader = { 'x-record-id': randomUUID(), origin: ALLOWED_ORIGIN };
    const blocked: readonly (readonly [string, string])[] = [
      ['POST', '/api/auth/sign-up/email'],
      ['POST', '/api/auth/sign-in/email'],
      ['POST', '/api/auth/two-factor/disable'],
      ['POST', '/api/auth/two-factor/verify-backup-code'],
      ['GET', '/api/auth/get-session'],
      ['GET', '/api/auth/ok'],
      ['GET', '/api/auth/email-otp/send'],
      ['GET', '/api/auth'],
    ];
    for (const [method, path] of blocked) {
      const res = await app.request(path, {
        method,
        headers: method === 'GET' ? {} : recordHeader,
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  test('enforces Origin check and body limit on auth POST routes', async () => {
    const { app } = createHarness();
    const badOrigin = await app.request('/api/auth/email-otp/send', {
      method: 'POST',
      headers: { origin: OTHER_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: OWNER_EMAIL }),
    });
    expect(badOrigin.status).toBe(403);

    const noOrigin = await app.request('/api/auth/email-otp/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: OWNER_EMAIL }),
    });
    expect(noOrigin.status).toBe(403);

    const oversized = await app.request('/api/auth/email-otp/send', {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: OWNER_EMAIL, pad: 'x'.repeat(70_000) }),
    });
    expect(oversized.status).toBe(413);
  });

  test('cookie helpers reject Domain variants and attribute injection', () => {
    expect(() =>
      assertHostSetCookieHeader(
        '__Host-flicker.session_token=abc; Path=/; HttpOnly; Secure; SameSite=Lax; Domain',
      ),
    ).toThrow();
    expect(() =>
      assertHostSetCookieHeader(
        '__Host-flicker.session_token=abc; Path=/; HttpOnly; Secure; SameSite=Lax; Domain = example.com',
      ),
    ).toThrow();
    expect(() =>
      assertHostSetCookieHeader(
        '__Host-flicker.session_token=abc\r\nX-Injected: 1; Path=/; HttpOnly; Secure; SameSite=Lax',
      ),
    ).toThrow();
    expect(() => buildSessionSetCookieHeader('abc; Path=/evil', 60)).toThrow();
    expect(() => buildSessionSetCookieHeader('abc\r\nX-Test: 1', 60)).toThrow();
    expect(() => buildSessionSetCookieHeader('abc\x00def', 60)).toThrow();
  });

  test('returns identical reply for known and unknown emails and logs mail failures safely (L-069)', async () => {
    const testEmail = createTestEmailAdapter();
    const { app, auth, logs } = createHarness({ emailAdapter: testEmail });

    const knownRes = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const unknownRes = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });
    await auth.flushBackgroundTasks();

    expect(knownRes.status).toBe(200);
    expect(unknownRes.status).toBe(200);
    expect(await knownRes.json()).toEqual({ ok: true });
    expect(await unknownRes.json()).toEqual({ ok: true });
    expect(testEmail.lastFor(OWNER_EMAIL)).toBeDefined();
    expect(testEmail.lastFor(UNKNOWN_EMAIL)).toBeUndefined();

    // Unknown user was never created.
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      const { rowCount } = await c.query('SELECT 1 FROM auth_users WHERE email = $1', [
        UNKNOWN_EMAIL,
      ]);
      expect(rowCount).toBe(0);
    });

    // Wrong OTP and unknown email return identical 401 bodies (ignoring requestId).
    const wrongOtpRes = await postJson(app, '/api/auth/email-otp/verify', {
      email: OWNER_EMAIL,
      otp: '000000',
    });
    const unknownVerifyRes = await postJson(app, '/api/auth/email-otp/verify', {
      email: UNKNOWN_EMAIL,
      otp: '000000',
    });
    expect(wrongOtpRes.status).toBe(401);
    expect(unknownVerifyRes.status).toBe(401);
    const wrongBody = (await wrongOtpRes.json()) as { error: { code: string; message: string } };
    const unknownBody = (await unknownVerifyRes.json()) as {
      error: { code: string; message: string };
    };
    expect(wrongBody.error.code).toBe('UNAUTHORIZED');
    expect(unknownBody.error.code).toBe('UNAUTHORIZED');
    expect(wrongBody.error.message).toBe(unknownBody.error.message);

    // Mail provider outage for a known email returns 200 { ok: true } AND logs auth.otp_send_failed safely.
    const failingHarness = createHarness({
      emailAdapter: {
        send: async () => {
          throw new Error(`provider-failure-${OWNER_EMAIL}`);
        },
      },
    });
    const outageRes = await postJson(failingHarness.app, '/api/auth/email-otp/send', {
      email: OWNER_EMAIL,
    });
    await failingHarness.auth.flushBackgroundTasks();
    expect(outageRes.status).toBe(200);
    expect(await outageRes.json()).toEqual({ ok: true });
    expect(failingHarness.logs.some((l) => l.includes('"event":"auth.otp_send_failed"'))).toBe(
      true,
    );

    // A refusal by the provider leaves its number in the log, and nothing of what it said.
    const refusedHarness = createHarness({
      emailAdapter: createBrevoEmailAdapter({
        apiKey: 'fake-key-value',
        senderEmail: 'noreply@example.com',
        fetch: async () => new Response(`provider-failure-${OWNER_EMAIL}`, { status: 403 }),
      }),
    });
    const refusedRes = await postJson(refusedHarness.app, '/api/auth/email-otp/send', {
      email: OWNER_EMAIL,
    });
    await refusedHarness.auth.flushBackgroundTasks();
    expect(await refusedRes.json()).toEqual({ ok: true });
    const refused = refusedHarness.logs.find((l) => l.includes('"auth.otp_send_failed"'));
    expect(refused).toContain('"status":403');

    for (const line of [...logs, ...failingHarness.logs, ...refusedHarness.logs]) {
      expect(line).not.toContain(OWNER_EMAIL);
      expect(line).not.toContain(UNKNOWN_EMAIL);
      expect(line).not.toContain('provider-failure');
    }
  });

  test('owner without 2FA signs in, records cf-connecting-ip only (L-132), and selects active own tenant', async () => {
    const harness = createHarness();
    const { verifyRes, otp } = await signInWithOtp(harness, OWNER_EMAIL, {
      'cf-connecting-ip': '198.51.100.7',
      'x-forwarded-for': '203.0.113.99',
    });
    expect(verifyRes.status).toBe(200);
    const cookie = readVerifiedCookiePair(verifyRes);
    const payload = (await verifyRes.json()) as {
      status: string;
      twoFactorEnabled: boolean;
      twoFactorOffered: boolean;
      user: { id: string; accountKind: string };
      tenants: Array<{ id: string; name: string }>;
    };
    expect(payload).toEqual({
      status: 'signed_in',
      twoFactorEnabled: false,
      twoFactorOffered: true,
      user: { id: OWNER_ID, accountKind: 'owner' },
      tenants: [{ id: TENANT_A, name: 'Cafe Alpha', status: 'active' }],
    });

    // auth_sessions.ip_address took cf-connecting-ip, never spoofed x-forwarded-for.
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      const { rows } = await c.query<{ ip_address: string }>(
        `SELECT ip_address FROM auth_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [OWNER_ID],
      );
      expect(rows[0]?.ip_address).toBe('198.51.100.7');
    });

    // Reusing the same OTP must fail.
    const replayOtp = await postJson(harness.app, '/api/auth/email-otp/verify', {
      email: OWNER_EMAIL,
      otp,
    });
    expect(replayOtp.status).toBe(401);

    // Selecting another restaurant returns 403.
    const selectOther = await postJson(
      harness.app,
      '/api/auth/select-tenant',
      { tenantId: TENANT_B },
      { cookie },
    );
    expect(selectOther.status).toBe(403);

    const selectOwn = await postJson(
      harness.app,
      '/api/auth/select-tenant',
      { tenantId: TENANT_A },
      { cookie },
    );
    expect(selectOwn.status).toBe(200);
    expect(await selectOwn.json()).toEqual({
      activeTenantId: TENANT_A,
      tenant: { id: TENANT_A, name: 'Cafe Alpha', status: 'active' },
    });

    const protectedRes = await harness.app.request('/api/protected', { headers: { cookie } });
    expect(protectedRes.status).toBe(200);
    expect(await protectedRes.json()).toEqual({
      ok: true,
      userId: OWNER_ID,
      activeTenantId: TENANT_A,
    });

    for (const line of harness.logs) {
      expect(line).not.toContain(OWNER_EMAIL);
      expect(line).not.toContain(otp);
    }
  });

  test('select-tenant rejects closed/pending tenants and resolveSession clears revoked or closed tenant', async () => {
    const harness = createHarness();
    const { verifyRes } = await signInWithOtp(harness, OWNER_TENANT_EMAIL);
    const cookie = readVerifiedCookiePair(verifyRes);

    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_CLOSED },
          { cookie },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_PENDING },
          { cookie },
        )
      ).status,
    ).toBe(403);

    // Select an active tenant, then remove membership -> activeTenantId must resolve as null.
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_EPHEMERAL },
          { cookie },
        )
      ).status,
    ).toBe(200);
    expect(
      (await (await harness.app.request('/api/protected', { headers: { cookie } })).json()) as {
        activeTenantId: string | null;
      },
    ).toMatchObject({ activeTenantId: TENANT_EPHEMERAL });

    await withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [
        TENANT_EPHEMERAL,
        OWNER_TENANT_ID,
      ]);
    });
    expect(
      (await (await harness.app.request('/api/protected', { headers: { cookie } })).json()) as {
        activeTenantId: string | null;
      },
    ).toMatchObject({ activeTenantId: null });

    // Select Tenant A, then close it temporarily -> activeTenantId must resolve as null.
    expect(
      (await postJson(harness.app, '/api/auth/select-tenant', { tenantId: TENANT_A }, { cookie }))
        .status,
    ).toBe(200);
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(`UPDATE tenants SET status = 'closed' WHERE id = $1`, [TENANT_A]);
    });
    try {
      const sessionJson = (await (
        await harness.app.request('/api/auth/session', { headers: { cookie } })
      ).json()) as { activeTenantId: string | null; tenants: unknown[] };
      expect(sessionJson.activeTenantId).toBeNull();
      expect(sessionJson.tenants).toEqual([]);
    } finally {
      await withClient(cluster.url('postgres', 'control'), async (c) => {
        await c.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [TENANT_A]);
      });
    }
  });

  test('promoting an owner with an active session to admin immediately enforces 2FA setup', async () => {
    const harness = createHarness();
    const { verifyRes } = await signInWithOtp(harness, OWNER_PROMOTE_EMAIL);
    const cookie = readVerifiedCookiePair(verifyRes);

    expect((await harness.app.request('/api/protected', { headers: { cookie } })).status).toBe(200);

    await withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(`UPDATE auth_users SET account_kind = 'admin' WHERE id = $1`, [
        OWNER_PROMOTE_ID,
      ]);
    });

    expect((await harness.app.request('/api/protected', { headers: { cookie } })).status).toBe(403);
    expect(
      (await postJson(harness.app, '/api/auth/select-tenant', { tenantId: TENANT_A }, { cookie }))
        .status,
    ).toBe(403);
    const sessionBody = (await (
      await harness.app.request('/api/auth/session', { headers: { cookie } })
    ).json()) as Record<string, unknown>;
    expect(sessionBody['twoFactorVerified']).toBe(false);
    expect(sessionBody['status']).toBe('two_factor_setup_required');
    expect(sessionBody['tenants']).toBeUndefined();
  });

  test('owner can opt into passwordless TOTP, rotates session, blocks replay, and requires TOTP after email code (L-047, L-140)', async () => {
    let clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({ now: () => clockMs });

    const { verifyRes: firstVerify, otp: firstOtp } = await signInWithOtp(
      harness,
      OWNER_OPTIN_EMAIL,
    );
    const initialCookie = readVerifiedCookiePair(firstVerify);

    const setupRes = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: initialCookie },
    );
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as Record<string, unknown>;
    expect(typeof setupBody['totpURI']).toBe('string');
    const totpUri = String(setupBody['totpURI']);
    const totpKey = extractSecretFromTotpUri(totpUri);
    const rawUriSecret = new URL(totpUri).searchParams.get('secret') ?? '';

    const badConfirm = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code: '999999' },
      { cookie: initialCookie },
    );
    expect(badConfirm.status).toBe(401);

    const step1 = computeTotpStep(clockMs, 30);
    const code1 = generateTotpCode(totpKey, step1, 6);
    const confirmRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code: code1 },
      { cookie: initialCookie },
    );
    expect(confirmRes.status).toBe(200);
    const rotatedCookie = readVerifiedCookiePair(confirmRes);
    expect(rotatedCookie).not.toBe(initialCookie);

    // Kept a few minutes in case the answer was lost, and good only for the second step.
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: initialCookie } })).status,
    ).toBe(403);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: rotatedCookie } })).status,
    ).toBe(200);

    // Sign out expires ALL __Host- auth cookies and deletes the session.
    const signOutRes = await postJson(
      harness.app,
      '/api/auth/sign-out',
      {},
      { cookie: rotatedCookie },
    );
    expect(signOutRes.status).toBe(200);
    const clearedNames = new Set<string>();
    for (const header of signOutRes.headers.getSetCookie()) {
      assertHostSetCookieHeader(header);
      expect(header).toContain('Max-Age=0');
      clearedNames.add(header.split('=', 1)[0] ?? '');
    }
    for (const name of Object.values(AUTH_COOKIE_NAMES)) {
      expect(clearedNames.has(name)).toBe(true);
    }
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: rotatedCookie } })).status,
    ).toBe(401);

    // Next email OTP sign-in MUST require the authenticator step (L-047, L-140).
    const { verifyRes: secondVerify, otp: secondOtp } = await signInWithOtp(
      harness,
      OWNER_OPTIN_EMAIL,
    );
    expect(secondVerify.status).toBe(200);
    const pendingCookie = readVerifiedCookiePair(secondVerify);
    expect(await secondVerify.json()).toEqual({
      status: 'two_factor_required',
      twoFactorRedirect: true,
    });

    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(403);
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_A },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(403);
    expect(
      (await postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie: pendingCookie }))
        .status,
    ).toBe(403);

    // Replaying the same 30s step code fails.
    const replayRes = await postJson(
      harness.app,
      '/api/auth/two-factor/verify-totp',
      { code: code1 },
      { cookie: pendingCookie },
    );
    expect(replayRes.status).toBe(401);

    clockMs += 30_000;
    const code2 = generateTotpCode(totpKey, computeTotpStep(clockMs, 30), 6);
    const verifyTotpRes = await postJson(
      harness.app,
      '/api/auth/two-factor/verify-totp',
      { code: code2 },
      { cookie: pendingCookie },
    );
    expect(verifyTotpRes.status).toBe(200);
    const finalCookie = readVerifiedCookiePair(verifyTotpRes);
    expect(finalCookie).not.toBe(pendingCookie);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: finalCookie } })).status,
    ).toBe(200);

    for (const line of harness.logs) {
      expect(line).not.toContain(OWNER_OPTIN_EMAIL);
      expect(line).not.toContain(firstOtp);
      expect(line).not.toContain(secondOtp);
      expect(line).not.toContain(rawUriSecret);
      expect(line).not.toContain(code1);
      expect(line).not.toContain(code2);
    }
  });

  test('confirming 2FA revokes all pre-existing sessions for the user', async () => {
    const clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({ now: () => clockMs });

    const s1 = await signInWithOtp(harness, OWNER_MULTI_SESSION_EMAIL);
    const cookie1 = readVerifiedCookiePair(s1.verifyRes);
    const s2 = await signInWithOtp(harness, OWNER_MULTI_SESSION_EMAIL);
    const cookie2 = readVerifiedCookiePair(s2.verifyRes);

    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: cookie1 } })).status,
    ).toBe(200);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: cookie2 } })).status,
    ).toBe(200);

    const setupRes = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: cookie1 },
    );
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(clockMs, 30));

    const confirmRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code },
      { cookie: cookie1 },
    );
    expect(confirmRes.status).toBe(200);
    const newCookie = readVerifiedCookiePair(confirmRes);

    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: cookie1 } })).status,
    ).toBe(403);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: cookie2 } })).status,
    ).toBe(401);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: newCookie } })).status,
    ).toBe(200);
  });

  test('admin without 2FA must enroll and confirm TOTP before accessing protected routes', async () => {
    const clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({ now: () => clockMs });

    const { verifyRes } = await signInWithOtp(harness, ADMIN_EMAIL);
    expect(verifyRes.status).toBe(200);
    const pendingCookie = readVerifiedCookiePair(verifyRes);
    expect(await verifyRes.json()).toEqual({
      status: 'two_factor_setup_required',
      twoFactorSetupRequired: true,
    });

    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(403);
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_A },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(403);

    const setupRes = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    expect(setupRes.status).toBe(200);
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(clockMs, 30));

    const confirmRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code },
      { cookie: pendingCookie },
    );
    expect(confirmRes.status).toBe(200);
    const fullCookie = readVerifiedCookiePair(confirmRes);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(403);
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: fullCookie } })).status,
    ).toBe(200);
  });

  test('two-factor/setup preserves failure counts, rejects with 429 while locked, and serializes with confirm (L-076)', async () => {
    let clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({
      now: () => clockMs,
      twoFactorMaxFailedAttempts: 3,
      twoFactorLockoutSeconds: 120,
    });

    const { verifyRes } = await signInWithOtp(harness, LOCK_EMAIL);
    const pendingCookie = readVerifiedCookiePair(verifyRes);
    const setup1 = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    expect(setup1.status).toBe(200);

    // Fail 2 times, re-run setup -> failure counter MUST NOT reset.
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/two-factor/confirm',
          { code: '000000' },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/two-factor/confirm',
          { code: '000001' },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(401);
    const setup2 = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    expect(setup2.status).toBe(200);
    const { totpURI } = (await setup2.json()) as { totpURI: string };
    const key = extractSecretFromTotpUri(totpURI);

    // 3rd wrong attempt triggers lockout immediately because counter was preserved.
    expect(
      (
        await postJson(
          harness.app,
          '/api/auth/two-factor/confirm',
          { code: '000002' },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(429);

    // Re-setup while locked is rejected with 429.
    const setupWhileLocked = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    expect(setupWhileLocked.status).toBe(429);

    // Valid code is rejected while locked.
    const validWhileLocked = generateTotpCode(key, computeTotpStep(clockMs, 30));
    const lockedRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code: validWhileLocked },
      { cookie: pendingCookie },
    );
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.headers.get('retry-after')).toBeTruthy();

    // After lockout expires, valid code succeeds.
    clockMs += 150_000;
    const validAfterUnlock = generateTotpCode(key, computeTotpStep(clockMs, 30));
    const unlockRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code: validAfterUnlock },
      { cookie: pendingCookie },
    );
    expect(unlockRes.status).toBe(200);
  });

  test('concurrent setup and confirm keep auth_users and auth_two_factors consistent', async () => {
    const clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({ now: () => clockMs });
    const { verifyRes } = await signInWithOtp(harness, RACE_EMAIL);
    const pendingCookie = readVerifiedCookiePair(verifyRes);

    const setupRes = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(clockMs, 30));

    const [concurrentSetup, concurrentConfirm] = await Promise.all([
      postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie: pendingCookie }),
      postJson(harness.app, '/api/auth/two-factor/confirm', { code }, { cookie: pendingCookie }),
    ]);

    expect([200, 401]).toContain(concurrentConfirm.status);
    if (concurrentConfirm.status === 200) {
      // Confirming replaces the session, so setup is refused: 403 if it had already read the old
      // session, 401 if it had not.
      expect([401, 403]).toContain(concurrentSetup.status);
      const late = await postJson(
        harness.app,
        '/api/auth/two-factor/setup',
        {},
        { cookie: pendingCookie },
      );
      // The old sign-in stays for a few minutes in case the answer to confirm is lost, but only for
      // the second step.
      expect(late.status).toBe(403);
    } else {
      expect(concurrentSetup.status).toBe(200);
    }

    await withClient(cluster.url('postgres', 'control'), async (c) => {
      const { rows } = await c.query<{ enabled: boolean; verified: boolean }>(
        `SELECT u.two_factor_enabled AS enabled, t.verified AS verified
         FROM auth_users u
         JOIN auth_two_factors t ON t.user_id = u.id
         WHERE u.id = $1`,
        [RACE_USER_ID],
      );
      expect(rows).toHaveLength(1);
      // Flag on user and verified flag on two_factors can never disagree.
      expect(rows[0]?.enabled).toBe(rows[0]?.verified);
    });
  });

  test('when the database does not answer nobody is signed out, but a sign-out clears the browser', async () => {
    const harness = createHarness();
    const { email } = await newPerson();
    const cookie = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    activeServices.splice(activeServices.indexOf(harness.auth), 1);
    await harness.auth.close();
    const asked = await harness.app.request('/api/protected', { headers: { cookie } });
    expect(asked.status).toBe(503);
    expect(asked.headers.get('Retry-After')).toBe('2');
    const left = await postJson(harness.app, '/api/auth/sign-out', {}, { cookie });
    expect(left.status).toBe(200);
    const cleared = left.headers.getSetCookie().filter((header) => header.includes('Max-Age=0'));
    expect(cleared).toHaveLength(Object.values(AUTH_COOKIE_NAMES).length);
  });

  test('concurrent sign-out and verify-totp never resurrects a signed-out session', async () => {
    let clockMs = Math.floor(Date.now() / 30_000) * 30_000 + 10_000;
    const harness = createHarness({ now: () => clockMs });

    const { verifyRes: firstVerify } = await signInWithOtp(harness, SIGNOUT_RACE_EMAIL);
    const initialCookie = readVerifiedCookiePair(firstVerify);
    const setupRes = await postJson(
      harness.app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: initialCookie },
    );
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const key = extractSecretFromTotpUri(totpURI);
    const confirmCode = generateTotpCode(key, computeTotpStep(clockMs, 30));
    const confirmRes = await postJson(
      harness.app,
      '/api/auth/two-factor/confirm',
      { code: confirmCode },
      { cookie: initialCookie },
    );
    expect(confirmRes.status).toBe(200);
    const fullCookie = readVerifiedCookiePair(confirmRes);
    await postJson(harness.app, '/api/auth/sign-out', {}, { cookie: fullCookie });

    clockMs += 30_000;
    const { verifyRes: pendingVerify } = await signInWithOtp(harness, SIGNOUT_RACE_EMAIL);
    const pendingCookie = readVerifiedCookiePair(pendingVerify);
    const totpCode = generateTotpCode(key, computeTotpStep(clockMs, 30));

    const [signOutRes, verifyTotpRes] = await Promise.all([
      postJson(harness.app, '/api/auth/sign-out', {}, { cookie: pendingCookie }),
      postJson(
        harness.app,
        '/api/auth/two-factor/verify-totp',
        { code: totpCode },
        { cookie: pendingCookie },
      ),
    ]);

    expect(signOutRes.status).toBe(200);
    expect([200, 401]).toContain(verifyTotpRes.status);
    // Original pending cookie must never stay valid afterward.
    expect(
      (await harness.app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(401);
    if (verifyTotpRes.status === 401) {
      await withClient(cluster.url('postgres', 'control'), async (c) => {
        // Not the first sign-in: turning two-step on keeps that one for a few minutes.
        const { rowCount } = await c.query(
          `SELECT 1 FROM auth_sessions WHERE user_id = $1 AND token <> $2`,
          [SIGNOUT_RACE_USER_ID, tokenOf(initialCookie)],
        );
        expect(rowCount).toBe(0);
      });
    }
  });

  test('rate-limits OTP send identically for known and unknown emails', async () => {
    const { app } = createHarness({ otpSendEmailLimit: 1, otpSendIpLimit: 10 });
    const known1 = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const known2 = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const unknown1 = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });
    const unknown2 = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });

    expect(known1.status).toBe(200);
    expect(Number(known1.headers.get('x-ratelimit-reset'))).toBeGreaterThan(1_700_000_000);
    expect(known2.status).toBe(429);
    expect(unknown1.status).toBe(200);
    expect(unknown2.status).toBe(429);
  });
});

/** A new person with their own sign-ins, so that tests do not disturb each other. */
async function newPerson(kind: 'owner' | 'admin' = 'owner') {
  const id = randomUUID();
  const email = `${id}@example.com`;
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
       VALUES ($1, $2, true, 'Person', $3)`,
      [id, email, kind],
    ),
  );
  return { id, email };
}

/** Time that starts now, because Better Auth stamps each sign-in with the real time. */
function movableClock() {
  let ahead = 0;
  return {
    now: () => Date.now() + ahead,
    forward: (minutes: number) => void (ahead += minutes * 60_000),
  };
}

const statusOf = async (harness: ReturnType<typeof createHarness>, cookie: string) =>
  (await harness.app.request('/api/protected', { headers: { cookie } })).status;

async function turnOnTwoStep(
  harness: ReturnType<typeof createHarness>,
  cookie: string,
  now: () => number,
) {
  const setup = await postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie });
  expect(setup.status).toBe(200);
  const body = (await setup.json()) as { totpURI: string; recoveryCodes: string[] };
  const code = generateTotpCode(extractSecretFromTotpUri(body.totpURI), computeTotpStep(now()));
  const confirm = await postJson(harness.app, '/api/auth/two-factor/confirm', { code }, { cookie });
  expect(confirm.status).toBe(200);
  return { cookie: readVerifiedCookiePair(confirm), recoveryCodes: body.recoveryCodes };
}

describe('a forgotten or lost sign-in', () => {
  test('cannot turn on two-step sign-in, and a new email code can', async () => {
    const clock = movableClock();
    const harness = createHarness({ now: clock.now });
    const { id, email } = await newPerson();
    const cookie = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);

    clock.forward(9);
    const setup = await postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie });
    const { totpURI } = (await setup.json()) as { totpURI: string };
    clock.forward(2);
    // The code is right, but it was on a screen that somebody may have walked away from.
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(clock.now()));
    for (const [path, body] of [
      ['confirm', { code }],
      ['setup', {}],
    ] as const) {
      const res = await postJson(harness.app, `/api/auth/two-factor/${path}`, body, { cookie });
      expect([path, res.status]).toEqual([path, 401]);
    }
    const stored = await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('SELECT two_factor_enabled FROM auth_users WHERE id = $1', [id]),
    );
    expect(stored.rows).toEqual([{ two_factor_enabled: false }]);
    expect(await statusOf(harness, cookie)).toBe(200);

    // Signing in again is all it takes. The new sign-in is stamped with the real time.
    const today = createHarness();
    const again = readVerifiedCookiePair((await signInWithOtp(today, email)).verifyRes);
    await turnOnTwoStep(today, again, Date.now);
  });

  test('sign out everywhere ends every sign-in of that person and nobody else’s', async () => {
    const harness = createHarness();
    const [owner, other] = [await newPerson(), await newPerson()];
    const signIn = async (email: string) =>
      readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const lost = await signIn(owner.email);
    const here = await signIn(owner.email);
    const others = await signIn(other.email);

    expect((await postJson(harness.app, '/api/auth/sign-out-everywhere', {})).status).toBe(401);
    expect(await statusOf(harness, lost)).toBe(200);

    const res = await postJson(harness.app, '/api/auth/sign-out-everywhere', {}, { cookie: here });
    expect(res.status).toBe(200);
    for (const header of res.headers.getSetCookie()) {
      assertHostSetCookieHeader(header);
      expect(header).toContain('Max-Age=0');
    }
    expect(await statusOf(harness, lost)).toBe(401);
    expect(await statusOf(harness, here)).toBe(401);
    expect(await statusOf(harness, others)).toBe(200);
  });

  test('sign out everywhere works without the authenticator, which may be on the lost phone', async () => {
    const harness = createHarness();
    const { email } = await newPerson();
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { cookie: lost } = await turnOnTwoStep(harness, first, Date.now);
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    expect(await statusOf(harness, pending)).toBe(403);
    const res = await postJson(
      harness.app,
      '/api/auth/sign-out-everywhere',
      {},
      { cookie: pending },
    );
    expect(res.status).toBe(200);
    expect(await statusOf(harness, lost)).toBe(401);
  });

  test('a code entered on the lost phone during sign out everywhere does not save it', async () => {
    const harness = createHarness();
    const { id, email } = await newPerson();
    const signIn = async () =>
      readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const lost = await signIn();
    const here = await signIn();
    const setup = await postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie: lost });
    const { totpURI } = (await setup.json()) as { totpURI: string };
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(Date.now()));

    const waiting = async (c: { query: (sql: string) => Promise<{ rows: unknown[] }> }) =>
      (await c.query(`SELECT 1 FROM pg_locks WHERE NOT granted`)).rows.length;
    const [out, confirm] = await withClient(cluster.url('postgres', 'control'), async (c) => {
      // Hold the person, so that both requests are under way before either can finish.
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM auth_users WHERE id = $1 FOR UPDATE', [id]);
      const first = postJson(harness.app, '/api/auth/sign-out-everywhere', {}, { cookie: here });
      await expect.poll(() => waiting(c)).toBe(1);
      const second = postJson(
        harness.app,
        '/api/auth/two-factor/confirm',
        { code },
        { cookie: lost },
      );
      await expect.poll(() => waiting(c)).toBe(2);
      await c.query('COMMIT');
      return Promise.all([first, second]);
    });
    expect([out.status, confirm.status]).toEqual([200, 401]);
    const left = await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('SELECT 1 FROM auth_sessions WHERE user_id = $1', [id]),
    );
    expect(left.rows).toEqual([]);
  });
});

describe('the restaurants’ activity log', () => {
  /** Turns two-step on, off with a recovery code, and signs out everywhere. */
  async function changeEverything(harness: ReturnType<typeof createHarness>, email: string) {
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { recoveryCodes } = await turnOnTwoStep(harness, first, Date.now);
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const code = recoveryCodes[0] ?? '';
    const send = (path: string, body: unknown, cookie: string) =>
      postJson(harness.app, `/api/auth/${path}`, body, { cookie });
    expect((await send('two-factor/recover', { code: 'A'.repeat(16) }, pending)).status).toBe(401);
    const recovered = await send('two-factor/recover', { code }, pending);
    expect(recovered.status).toBe(200);
    const cookie = readVerifiedCookiePair(recovered);
    expect((await send('sign-out-everywhere', {}, cookie)).status).toBe(200);
  }

  test('says so in each of the owner’s restaurants and in no other', async () => {
    const dataDb = openDatabase(cluster.url('flicker_app', 'data'));
    try {
      const { id, email } = await newPerson();
      const [one, two, foreign] = [randomUUID(), randomUUID(), randomUUID()];
      await withClient(cluster.url('postgres', 'control'), async (c) => {
        await c.query(
          `INSERT INTO tenants (id, name, status)
           VALUES ($1, 'One', 'active'), ($2, 'Two', 'active'), ($3, 'Foreign', 'active')`,
          [one, two, foreign],
        );
        await c.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $3), ($2, $3)', [
          one,
          two,
          id,
        ]);
      });
      await changeEverything(createHarness({ dataDb }), email);
      const { rows } = await withClient(cluster.url('postgres', 'data'), (c) =>
        c.query(
          `SELECT tenant_id, action FROM activity_log
            WHERE user_id = $1 OR tenant_id = $2 ORDER BY at`,
          [id, foreign],
        ),
      );
      const actions = ['sign_in.two_step_on', 'sign_in.two_step_off', 'sign_in.ended_everywhere'];
      for (const tenantId of [one, two]) {
        expect(rows.filter((r) => r.tenant_id === tenantId).map((r) => r.action)).toEqual(actions);
      }
      expect(rows).toHaveLength(6);
    } finally {
      await dataDb.close();
    }
  });

  test('one restaurant whose log cannot be written does not leave the others without', async () => {
    const real = openDatabase(cluster.url('flicker_app', 'data'));
    try {
      const { id, email } = await newPerson();
      const [broken, fine] = [randomUUID(), randomUUID()];
      await withClient(cluster.url('postgres', 'control'), async (c) => {
        await c.query(
          `INSERT INTO tenants (id, name, status)
           VALUES ($1, 'Broken', 'active'), ($2, 'Fine', 'active')`,
          [broken, fine],
        );
        await c.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $3), ($2, $3)', [
          broken,
          fine,
          id,
        ]);
      });
      const dataDb: Database = {
        ...real,
        withTenant: (session, work) =>
          session.tenantId === broken
            ? Promise.reject(new Error('This log cannot be written'))
            : real.withTenant(session, work),
      };
      const harness = createHarness({ dataDb });
      await changeEverything(harness, email);
      const { rows } = await withClient(cluster.url('postgres', 'data'), (c) =>
        c.query('SELECT tenant_id FROM activity_log WHERE user_id = $1', [id]),
      );
      expect(rows).toEqual([{ tenant_id: fine }, { tenant_id: fine }, { tenant_id: fine }]);
      expect(harness.logs.filter((line) => line.includes('INTERNAL_ERROR'))).toHaveLength(3);
    } finally {
      await real.close();
    }
  });

  test('a log that cannot be written does not stop an owner, and shows in the server’s log', async () => {
    const dataDb = openDatabase(cluster.url('flicker_app', 'data'));
    await dataDb.close();
    const { id, email } = await newPerson();
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)', [TENANT_A, id]),
    );
    const harness = createHarness({ dataDb });
    await changeEverything(harness, email);
    expect(harness.logs.filter((line) => line.includes('INTERNAL_ERROR'))).toHaveLength(3);
  });
});

describe('recovery codes', () => {
  const recover = (harness: ReturnType<typeof createHarness>, cookie: string, code: string) =>
    postJson(harness.app, '/api/auth/two-factor/recover', { code }, { cookie });

  test('one gets an owner in, and turns off the lost authenticator and its sign-ins', async () => {
    const harness = createHarness();
    const { id, email } = await newPerson();
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { cookie: lost, recoveryCodes } = await turnOnTwoStep(harness, first, Date.now);
    expect(new Set(recoveryCodes).size).toBe(8);
    const [code = '', unused = ''] = recoveryCodes;
    expect(code).toMatch(/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
    const stored = await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('SELECT backup_codes FROM auth_two_factors WHERE user_id = $1', [id]),
    );
    expect(JSON.stringify(stored.rows)).not.toContain(code.replaceAll('-', ''));

    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    expect((await recover(harness, pending, 'AAAA-AAAA-AAAA-AAAA')).status).toBe(401);
    expect((await recover(harness, pending, 'short')).status).toBe(400);
    const res = await recover(harness, pending, ` ${code.toLowerCase().replaceAll('-', ' ')}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'signed_in', twoFactorEnabled: false });
    const cookie = readVerifiedCookiePair(res);
    expect(await statusOf(harness, cookie)).toBe(200);
    expect(await statusOf(harness, lost)).toBe(401);
    expect(await statusOf(harness, pending)).toBe(401);
    expect((await recover(harness, cookie, unused)).status).toBe(403);

    // A new authenticator brings new codes, and the old ones stay dead.
    const next = await turnOnTwoStep(harness, cookie, Date.now);
    expect(next.recoveryCodes).not.toContain(unused);
    const later = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    expect((await recover(harness, later, unused)).status).toBe(401);
    const events = harness.logs.map((line) => (JSON.parse(line) as { event: string }).event);
    expect(events.filter((e) => e === 'auth.recovery_code_used')).toHaveLength(1);
    expect(events.filter((e) => e === 'auth.recovery_code_failed')).toHaveLength(2);
    for (const line of harness.logs) {
      expect(line).not.toContain(code);
      expect(line).not.toContain(code.replaceAll('-', ''));
      expect(line).not.toContain(email);
    }
  });

  test('an admin who uses one must set up a new authenticator before anything else', async () => {
    const harness = createHarness();
    const { email } = await newPerson('admin');
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { recoveryCodes } = await turnOnTwoStep(harness, first, Date.now);
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const res = await recover(harness, pending, recoveryCodes[7] ?? '');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'two_factor_setup_required',
      twoFactorSetupRequired: true,
    });
    const cookie = readVerifiedCookiePair(res);
    expect(await statusOf(harness, cookie)).toBe(403);
    await turnOnTwoStep(harness, cookie, Date.now);
  });

  test('do not work before the authenticator is confirmed, or for somebody else', async () => {
    const harness = createHarness();
    const [one, two] = [await newPerson(), await newPerson()];
    const cookies = [];
    for (const { email } of [one, two]) {
      cookies.push(readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes));
    }
    const [a = '', b = ''] = cookies;
    const setup = await postJson(harness.app, '/api/auth/two-factor/setup', {}, { cookie: a });
    const early = ((await setup.json()) as { recoveryCodes: string[] }).recoveryCodes[0] ?? '';
    expect((await recover(harness, a, early)).status).toBe(403);
    const { recoveryCodes } = await turnOnTwoStep(harness, a, Date.now);
    await turnOnTwoStep(harness, b, Date.now);
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, two.email)).verifyRes);
    expect((await recover(harness, pending, recoveryCodes[0] ?? '')).status).toBe(401);
  });

  test('wrong ones share the count and the lock with wrong authenticator codes', async () => {
    const harness = createHarness({ twoFactorMaxFailedAttempts: 3 });
    const { email } = await newPerson();
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { recoveryCodes } = await turnOnTwoStep(harness, first, Date.now);
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const wrong = 'AAAA-AAAA-AAAA-AAAA';
    const totp = await postJson(
      harness.app,
      '/api/auth/two-factor/verify-totp',
      { code: '000000' },
      { cookie: pending },
    );
    expect(totp.status).toBe(401);
    expect((await recover(harness, pending, wrong)).status).toBe(401);
    expect((await recover(harness, pending, wrong)).status).toBe(429);
    expect((await recover(harness, pending, recoveryCodes[0] ?? '')).status).toBe(429);
  });

  test('one code sent twice together works once', async () => {
    const harness = createHarness();
    const { email } = await newPerson();
    const first = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const { recoveryCodes } = await turnOnTwoStep(harness, first, Date.now);
    const a = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const b = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    const code = recoveryCodes[0] ?? '';
    const both = await Promise.all([recover(harness, a, code), recover(harness, b, code)]);
    expect(both.filter((res) => res.status === 200)).toHaveLength(1);
  });
});

describe('turning on two-step sign-in', () => {
  type Harness = ReturnType<typeof createHarness>;
  const post = (h: Harness, path: string, body: unknown, cookie: string) =>
    postJson(h.app, `/api/auth/${path}`, body, { cookie });
  const sessionOf = async (h: Harness, cookie: string) => {
    const res = await h.app.request('/api/auth/session', { headers: { cookie } });
    return (await res.json()) as Record<string, unknown>;
  };

  /** An owner who has chosen their restaurant, with the authenticator's key in hand. */
  async function readyToConfirm(now: () => number, issuer?: string) {
    const harness = createHarness({ now, ...(issuer !== undefined ? { issuer } : {}) });
    const { id, email } = await newPerson();
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)', [TENANT_A, id]),
    );
    const cookie = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    expect((await post(harness, 'select-tenant', { tenantId: TENANT_A }, cookie)).status).toBe(200);
    const setup = await post(harness, 'two-factor/setup', {}, cookie);
    const body = (await setup.json()) as { totpURI: string; recoveryCodes: string[] };
    const code = () =>
      generateTotpCode(extractSecretFromTotpUri(body.totpURI), computeTotpStep(now()));
    const turnOn = async () => {
      const used = code();
      const res = await post(harness, 'two-factor/confirm', { code: used }, cookie);
      expect(res.status).toBe(200);
      return { on: readVerifiedCookiePair(res), used };
    };
    return { harness, id, email, cookie, code, turnOn, ...body };
  }

  test('keeps the restaurant, and only while the person still belongs to it', async () => {
    const { harness, id, turnOn } = await readyToConfirm(Date.now);
    const { on } = await turnOn();
    expect(await sessionOf(harness, on)).toMatchObject({
      status: 'signed_in',
      twoFactorEnabled: true,
      activeTenantId: TENANT_A,
    });
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query('DELETE FROM tenant_members WHERE user_id = $1', [id]),
    );
    expect(await sessionOf(harness, on)).toMatchObject({ activeTenantId: null, tenants: [] });
  });

  test('a lost answer: the old sign-in passes the second step, and does nothing else', async () => {
    const clock = movableClock();
    const { harness, cookie, code, turnOn } = await readyToConfirm(clock.now);
    const { used } = await turnOn();

    expect(await sessionOf(harness, cookie)).toMatchObject({ status: 'two_factor_required' });
    expect(await statusOf(harness, cookie)).toBe(403);
    for (const [path, body] of [
      ['two-factor/confirm', { code: used }],
      ['two-factor/setup', {}],
      ['two-factor/recovery-codes', { code: used }],
      ['select-tenant', { tenantId: TENANT_A }],
    ] as const) {
      expect([path, (await post(harness, path, body, cookie)).status]).toEqual([path, 403]);
    }
    const verify = (typed: string) =>
      post(harness, 'two-factor/verify-totp', { code: typed }, cookie);
    expect((await verify(used)).status).toBe(401);
    clock.forward(1);
    const res = await verify(code());
    expect(res.status).toBe(200);
    expect(await sessionOf(harness, readVerifiedCookiePair(res))).toMatchObject({
      status: 'signed_in',
      activeTenantId: TENANT_A,
    });
    expect(await statusOf(harness, cookie)).toBe(401);
  });

  test('a lost answer: the old sign-in ends by itself after ten minutes', async () => {
    const clock = movableClock();
    const { harness, cookie, code, turnOn } = await readyToConfirm(clock.now);
    await turnOn();
    clock.forward(11);
    expect(await statusOf(harness, cookie)).toBe(401);
    const late = await post(harness, 'two-factor/verify-totp', { code: code() }, cookie);
    expect(late.status).toBe(401);
  });

  test('new recovery codes take the authenticator again, and the old ones stop working', async () => {
    const clock = movableClock();
    const { harness, email, cookie, code, turnOn, recoveryCodes } = await readyToConfirm(clock.now);
    const renew = (typed: string, from: string) =>
      post(harness, 'two-factor/recovery-codes', { code: typed }, from);
    // Not before two-step is on.
    expect((await renew(code(), cookie)).status).toBe(403);
    const { on, used } = await turnOn();
    for (const wrong of [used, '000000']) expect((await renew(wrong, on)).status).toBe(401);
    clock.forward(1);
    // Someone who has only passed the email code is still at the second step.
    const pending = readVerifiedCookiePair((await signInWithOtp(harness, email)).verifyRes);
    expect((await renew(code(), pending)).status).toBe(403);

    const res = await renew(code(), on);
    expect(res.status).toBe(200);
    const fresh = ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes;
    expect(new Set([...fresh, ...recoveryCodes]).size).toBe(16);
    expect(await statusOf(harness, on)).toBe(200);
    const recover = async (typed = '') =>
      (await post(harness, 'two-factor/recover', { code: typed }, pending)).status;
    expect(await recover(recoveryCodes[0])).toBe(401);
    expect(await recover(fresh[0])).toBe(200);
    for (const line of harness.logs) {
      for (const one of fresh) expect(line).not.toContain(one);
    }
  });

  test('new recovery codes: wrong tries count towards the lock', async () => {
    const { harness, turnOn } = await readyToConfirm(Date.now);
    const { on } = await turnOn();
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await post(harness, 'two-factor/recovery-codes', { code: '000000' }, on);
      statuses.push(res.status);
    }
    expect(statuses).toEqual([...Array<number>(9).fill(401), 429]);
  });

  test('new recovery codes are never shown on a shared device', async () => {
    const clock = movableClock();
    const { harness, code, turnOn } = await readyToConfirm(clock.now);
    const { on } = await turnOn();
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      const { rowCount } = await c.query(
        'UPDATE auth_sessions SET shared_device = true WHERE token = $1',
        [tokenOf(on)],
      );
      expect(rowCount).toBe(1);
    });
    clock.forward(1);
    const res = await post(harness, 'two-factor/recovery-codes', { code: code() }, on);
    expect(res.status).toBe(403);
  });

  test('the authenticator app shows the name from the settings', async () => {
    const { totpURI, turnOn } = await readyToConfirm(Date.now, 'Public Name');
    expect(new URL(totpURI).searchParams.get('issuer')).toBe('Public Name');
    expect(decodeURIComponent(new URL(totpURI).pathname)).toMatch(/Public Name:/);
    await turnOn();
  });
});

describe('signup mail has limits for each day', () => {
  const send = (harness: ReturnType<typeof createHarness>, email: string, ip: string) =>
    postJson(harness.app, '/api/auth/signup/send', { email }, { 'cf-connecting-ip': ip });
  const address = () => `signup-${randomUUID()}@example.com`;

  test('one network gets ten, and another network still gets its code', async () => {
    const clock = movableClock();
    const harness = createHarness({ now: clock.now });
    for (let i = 0; i < 10; i++) {
      expect((await send(harness, address(), '203.0.113.1')).status).toBe(200);
    }
    expect((await send(harness, address(), '203.0.113.1')).status).toBe(429);
    expect((await send(harness, address(), '203.0.113.2')).status).toBe(200);

    clock.forward(24 * 60 + 1);
    expect((await send(harness, address(), '203.0.113.1')).status).toBe(200);
  });

  test('one address gets ten, from however many networks', async () => {
    const harness = createHarness();
    const email = address();
    for (let i = 0; i < 10; i++) {
      expect((await send(harness, email, `198.51.100.${i + 1}`)).status).toBe(200);
    }
    expect((await send(harness, email, '198.51.100.99')).status).toBe(429);
  });

  test('refused calls use up none of the total, and a full total is logged once per window', async () => {
    const clock = movableClock();
    const harness = createHarness({ signupDayTotal: 2, now: clock.now });
    for (let i = 0; i < 5; i++) {
      expect((await send(harness, 'not an address', '192.0.2.1')).status).toBe(400);
    }
    expect((await send(harness, address(), '192.0.2.1')).status).toBe(200);
    expect((await send(harness, address(), '192.0.2.2')).status).toBe(200);
    expect(harness.logs.join()).not.toContain('auth.signup_limit_reached');
    expect((await send(harness, address(), '192.0.2.3')).status).toBe(429);
    expect((await send(harness, address(), '192.0.2.4')).status).toBe(429);
    expect((await send(harness, address(), '192.0.2.5')).status).toBe(429);
    const warnings = () =>
      harness.logs.filter((line) => line.includes('auth.signup_limit_reached'));
    expect(warnings()).toHaveLength(1);

    clock.forward(24 * 60 + 1);
    expect((await send(harness, address(), '192.0.2.6')).status).toBe(200);
    expect((await send(harness, address(), '192.0.2.7')).status).toBe(200);
    expect((await send(harness, address(), '192.0.2.8')).status).toBe(429);
    expect((await send(harness, address(), '192.0.2.9')).status).toBe(429);
    expect(warnings()).toHaveLength(2);
  });
});
