import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createStationApp } from '../src/app';
import { createLogger } from '../src/logger';
import { assertHostSetCookieHeader, AUTH_COOKIE_NAMES } from './cookies';
import { createTestEmailAdapter, type EmailAdapter } from './email';
import { AUTH_SKIP_RECORD_ID_ROUTES, KNOWN_BETTER_AUTH_ENDPOINTS } from './manifest';
import { createAuthService, getAuthSession, type AuthService } from './service';
import { computeTotpStep, decodeBase32, generateTotpCode } from './totp';

const cluster = testDatabases();
const ALLOWED_ORIGIN = 'https://app.flicker.example.com';
const OTHER_ORIGIN = 'https://evil.example.com';
const TEST_SIGNING_VALUE = 'unit-test-placeholder-only-value-not-real';

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const OWNER_ID = randomUUID();
const OWNER_OPTIN_ID = randomUUID();
const ADMIN_ID = randomUUID();
const LOCK_USER_ID = randomUUID();

const OWNER_EMAIL = 'owner@example.com';
const OWNER_OPTIN_EMAIL = 'owner-optin@example.com';
const ADMIN_EMAIL = 'admin@example.com';
const LOCK_EMAIL = 'lockout@example.com';
const UNKNOWN_EMAIL = 'unknown-marker-91827@example.com';

const activeServices: AuthService[] = [];

beforeAll(async () => {
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(
      `INSERT INTO tenants (id, name, status)
       VALUES ($1, 'Cafe Alpha', 'active'),
              ($2, 'Cafe Beta', 'active')`,
      [TENANT_A, TENANT_B],
    );
    await c.query(
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind, two_factor_enabled)
       VALUES ($1, $5, true, 'Owner Alpha', 'owner', false),
              ($2, $6, true, 'Owner OptIn', 'owner', false),
              ($3, $7, true, 'Admin One', 'admin', false),
              ($4, $8, true, 'Lock User', 'admin', false)`,
      [
        OWNER_ID,
        OWNER_OPTIN_ID,
        ADMIN_ID,
        LOCK_USER_ID,
        OWNER_EMAIL,
        OWNER_OPTIN_EMAIL,
        ADMIN_EMAIL,
        LOCK_EMAIL,
      ],
    );
    await c.query(
      `INSERT INTO tenant_members (tenant_id, user_id)
       VALUES ($1, $2),
              ($1, $3),
              ($1, $4)`,
      [TENANT_A, OWNER_ID, OWNER_OPTIN_ID, LOCK_USER_ID],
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
}) {
  const logs: string[] = [];
  const emailAdapter = overrides?.emailAdapter ?? createTestEmailAdapter();
  const auth = createAuthService({
    authDatabaseUrl: cluster.url('flicker_auth', 'control'),
    secret: TEST_SIGNING_VALUE,
    baseUrl: ALLOWED_ORIGIN,
    trustedOrigins: [ALLOWED_ORIGIN],
    emailAdapter,
    ...(overrides?.now !== undefined ? { now: overrides.now } : {}),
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
      selectTenantIp: { limit: 50, windowMs: 60_000 },
      signOutIp: { limit: 50, windowMs: 60_000 },
    },
  });
  activeServices.push(auth);

  const app = createStationApp({
    allowedOrigins: [ALLOWED_ORIGIN],
    logger: createLogger({ write: (line) => logs.push(line) }),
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

  test('returns identical reply for known and unknown emails and hides mail errors (L-069)', async () => {
    const testEmail = createTestEmailAdapter();
    const { app, logs } = createHarness({ emailAdapter: testEmail });

    const knownRes = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const unknownRes = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });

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

    // Mail provider outage for a known email still returns identical 200 { ok: true }.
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
    expect(outageRes.status).toBe(200);
    expect(await outageRes.json()).toEqual({ ok: true });

    for (const line of [...logs, ...failingHarness.logs]) {
      expect(line).not.toContain(OWNER_EMAIL);
      expect(line).not.toContain(UNKNOWN_EMAIL);
      expect(line).not.toContain('provider-failure');
    }
  });

  test('owner without 2FA signs in, gets __Host- cookie, selects own tenant, and cannot select another', async () => {
    const testEmail = createTestEmailAdapter();
    const { app, logs } = createHarness({ emailAdapter: testEmail });

    await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const otp = extractOtp(testEmail.lastFor(OWNER_EMAIL)?.text ?? '');
    const verifyRes = await postJson(app, '/api/auth/email-otp/verify', {
      email: OWNER_EMAIL,
      otp,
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

    // Reusing the same OTP must fail.
    const replayOtp = await postJson(app, '/api/auth/email-otp/verify', {
      email: OWNER_EMAIL,
      otp,
    });
    expect(replayOtp.status).toBe(401);

    // Selecting own restaurant succeeds; another restaurant returns 403.
    const selectOther = await postJson(
      app,
      '/api/auth/select-tenant',
      { tenantId: TENANT_B },
      { cookie },
    );
    expect(selectOther.status).toBe(403);

    const selectOwn = await postJson(
      app,
      '/api/auth/select-tenant',
      { tenantId: TENANT_A },
      { cookie },
    );
    expect(selectOwn.status).toBe(200);
    expect(await selectOwn.json()).toEqual({
      activeTenantId: TENANT_A,
      tenant: { id: TENANT_A, name: 'Cafe Alpha', status: 'active' },
    });

    const protectedRes = await app.request('/api/protected', { headers: { cookie } });
    expect(protectedRes.status).toBe(200);
    expect(await protectedRes.json()).toEqual({
      ok: true,
      userId: OWNER_ID,
      activeTenantId: TENANT_A,
    });

    for (const line of logs) {
      expect(line).not.toContain(OWNER_EMAIL);
      expect(line).not.toContain(otp);
    }
  });

  test('owner can opt into passwordless TOTP, rotates session, blocks replay, and requires TOTP after email code (L-047, L-140)', async () => {
    let clockMs = 1_800_000_010_000;
    const testEmail = createTestEmailAdapter();
    const { app, logs } = createHarness({
      emailAdapter: testEmail,
      now: () => clockMs,
    });

    // Sign in with email OTP first.
    await postJson(app, '/api/auth/email-otp/send', { email: OWNER_OPTIN_EMAIL });
    const firstOtp = extractOtp(testEmail.lastFor(OWNER_OPTIN_EMAIL)?.text ?? '');
    const firstVerify = await postJson(app, '/api/auth/email-otp/verify', {
      email: OWNER_OPTIN_EMAIL,
      otp: firstOtp,
    });
    const initialCookie = readVerifiedCookiePair(firstVerify);

    // Passwordless TOTP setup.
    const setupRes = await postJson(
      app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: initialCookie },
    );
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { totpURI: string; backupCodes: string[] };
    expect(setupBody.totpURI).toContain('otpauth://totp/');
    expect(setupBody.backupCodes.length).toBeGreaterThan(0);
    const totpKey = extractSecretFromTotpUri(setupBody.totpURI);
    const rawUriSecret = new URL(setupBody.totpURI).searchParams.get('secret') ?? '';

    // Wrong confirmation code is rejected.
    const badConfirm = await postJson(
      app,
      '/api/auth/two-factor/confirm',
      { code: '999999' },
      { cookie: initialCookie },
    );
    expect(badConfirm.status).toBe(401);

    // Valid confirmation enables 2FA and rotates the session cookie.
    const step1 = computeTotpStep(clockMs, 30);
    const code1 = generateTotpCode(totpKey, step1, 6);
    const confirmRes = await postJson(
      app,
      '/api/auth/two-factor/confirm',
      { code: code1 },
      { cookie: initialCookie },
    );
    expect(confirmRes.status).toBe(200);
    const rotatedCookie = readVerifiedCookiePair(confirmRes);
    expect(rotatedCookie).not.toBe(initialCookie);

    // Old pre-2FA cookie is revoked.
    expect(
      (await app.request('/api/protected', { headers: { cookie: initialCookie } })).status,
    ).toBe(401);
    expect(
      (await app.request('/api/protected', { headers: { cookie: rotatedCookie } })).status,
    ).toBe(200);

    // Sign out clears __Host- cookies and revokes the DB session.
    const signOutRes = await postJson(app, '/api/auth/sign-out', {}, { cookie: rotatedCookie });
    expect(signOutRes.status).toBe(200);
    for (const header of signOutRes.headers.getSetCookie()) {
      assertHostSetCookieHeader(header);
      expect(header).toContain('Max-Age=0');
    }
    expect(
      (await app.request('/api/protected', { headers: { cookie: rotatedCookie } })).status,
    ).toBe(401);

    // Next email OTP sign-in MUST require the authenticator step (L-047, L-140).
    await postJson(app, '/api/auth/email-otp/send', { email: OWNER_OPTIN_EMAIL });
    const secondOtp = extractOtp(testEmail.lastFor(OWNER_OPTIN_EMAIL)?.text ?? '');
    const secondVerify = await postJson(app, '/api/auth/email-otp/verify', {
      email: OWNER_OPTIN_EMAIL,
      otp: secondOtp,
    });
    expect(secondVerify.status).toBe(200);
    const pendingCookie = readVerifiedCookiePair(secondVerify);
    expect(await secondVerify.json()).toEqual({
      status: 'two_factor_required',
      twoFactorRedirect: true,
    });

    // Protected route, select-tenant, and re-enrolling 2FA are all refused while pending.
    expect(
      (await app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(403);
    expect(
      (
        await postJson(
          app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_A },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(403);
    expect(
      (await postJson(app, '/api/auth/two-factor/setup', {}, { cookie: pendingCookie })).status,
    ).toBe(403);
    const pendingSession = (await (
      await app.request('/api/auth/session', { headers: { cookie: pendingCookie } })
    ).json()) as Record<string, unknown>;
    expect(pendingSession['twoFactorVerified']).toBe(false);
    expect(pendingSession['tenants']).toBeUndefined();

    // Replaying the same 30s step code fails.
    const replayRes = await postJson(
      app,
      '/api/auth/two-factor/verify-totp',
      { code: code1 },
      { cookie: pendingCookie },
    );
    expect(replayRes.status).toBe(401);

    // Advancing to the next 30s step succeeds and rotates session cookie.
    clockMs += 30_000;
    const code2 = generateTotpCode(totpKey, computeTotpStep(clockMs, 30), 6);
    const verifyTotpRes = await postJson(
      app,
      '/api/auth/two-factor/verify-totp',
      { code: code2 },
      { cookie: pendingCookie },
    );
    expect(verifyTotpRes.status).toBe(200);
    const finalCookie = readVerifiedCookiePair(verifyTotpRes);
    expect(finalCookie).not.toBe(pendingCookie);
    expect((await app.request('/api/protected', { headers: { cookie: finalCookie } })).status).toBe(
      200,
    );

    // Marker check: never leak emails, OTPs, TOTP secrets, or backup codes into logs (L-039).
    for (const line of logs) {
      expect(line).not.toContain(OWNER_OPTIN_EMAIL);
      expect(line).not.toContain(firstOtp);
      expect(line).not.toContain(secondOtp);
      expect(line).not.toContain(rawUriSecret);
      expect(line).not.toContain(code1);
      expect(line).not.toContain(code2);
      for (const backup of setupBody.backupCodes) {
        expect(line).not.toContain(backup);
      }
    }
  });

  test('admin without 2FA must enroll and confirm TOTP before accessing protected routes', async () => {
    const clockMs = 1_800_001_010_000;
    const testEmail = createTestEmailAdapter();
    const { app } = createHarness({ emailAdapter: testEmail, now: () => clockMs });

    await postJson(app, '/api/auth/email-otp/send', { email: ADMIN_EMAIL });
    const otp = extractOtp(testEmail.lastFor(ADMIN_EMAIL)?.text ?? '');
    const verifyRes = await postJson(app, '/api/auth/email-otp/verify', {
      email: ADMIN_EMAIL,
      otp,
    });
    expect(verifyRes.status).toBe(200);
    const pendingCookie = readVerifiedCookiePair(verifyRes);
    expect(await verifyRes.json()).toEqual({
      status: 'two_factor_setup_required',
      twoFactorSetupRequired: true,
    });

    expect(
      (await app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(403);
    expect(
      (
        await postJson(
          app,
          '/api/auth/select-tenant',
          { tenantId: TENANT_A },
          { cookie: pendingCookie },
        )
      ).status,
    ).toBe(403);

    const setupRes = await postJson(
      app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    expect(setupRes.status).toBe(200);
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const code = generateTotpCode(extractSecretFromTotpUri(totpURI), computeTotpStep(clockMs, 30));

    const confirmRes = await postJson(
      app,
      '/api/auth/two-factor/confirm',
      { code },
      { cookie: pendingCookie },
    );
    expect(confirmRes.status).toBe(200);
    const fullCookie = readVerifiedCookiePair(confirmRes);
    expect(
      (await app.request('/api/protected', { headers: { cookie: pendingCookie } })).status,
    ).toBe(401);
    expect((await app.request('/api/protected', { headers: { cookie: fullCookie } })).status).toBe(
      200,
    );
  });

  test('TOTP failures lock the account under row lock and unlock after lockout duration (L-076)', async () => {
    let clockMs = 1_800_002_010_000;
    const testEmail = createTestEmailAdapter();
    const { app } = createHarness({
      emailAdapter: testEmail,
      now: () => clockMs,
      twoFactorMaxFailedAttempts: 3,
      twoFactorLockoutSeconds: 120,
    });

    await postJson(app, '/api/auth/email-otp/send', { email: LOCK_EMAIL });
    const otp = extractOtp(testEmail.lastFor(LOCK_EMAIL)?.text ?? '');
    const verifyRes = await postJson(app, '/api/auth/email-otp/verify', {
      email: LOCK_EMAIL,
      otp,
    });
    const pendingCookie = readVerifiedCookiePair(verifyRes);
    const setupRes = await postJson(
      app,
      '/api/auth/two-factor/setup',
      {},
      { cookie: pendingCookie },
    );
    const { totpURI } = (await setupRes.json()) as { totpURI: string };
    const key = extractSecretFromTotpUri(totpURI);

    const wrongAttempts = await Promise.all([
      postJson(app, '/api/auth/two-factor/confirm', { code: '000000' }, { cookie: pendingCookie }),
      postJson(app, '/api/auth/two-factor/confirm', { code: '000001' }, { cookie: pendingCookie }),
      postJson(app, '/api/auth/two-factor/confirm', { code: '000002' }, { cookie: pendingCookie }),
    ]);
    expect(wrongAttempts.map((r) => r.status).sort()).toEqual([401, 401, 429]);

    // Valid code is rejected while locked.
    const validWhileLocked = generateTotpCode(key, computeTotpStep(clockMs, 30));
    const lockedRes = await postJson(
      app,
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
      app,
      '/api/auth/two-factor/confirm',
      { code: validAfterUnlock },
      { cookie: pendingCookie },
    );
    expect(unlockRes.status).toBe(200);
  });

  test('rate-limits OTP send identically for known and unknown emails', async () => {
    const { app } = createHarness({ otpSendEmailLimit: 1, otpSendIpLimit: 10 });
    const known1 = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const known2 = await postJson(app, '/api/auth/email-otp/send', { email: OWNER_EMAIL });
    const unknown1 = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });
    const unknown2 = await postJson(app, '/api/auth/email-otp/send', { email: UNKNOWN_EMAIL });

    expect(known1.status).toBe(200);
    expect(known2.status).toBe(429);
    expect(unknown1.status).toBe(200);
    expect(unknown2.status).toBe(429);
  });
});
