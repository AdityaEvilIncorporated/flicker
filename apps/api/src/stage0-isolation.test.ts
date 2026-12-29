import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { discoverDockMigrationDirs, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockDefinition, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createAuthService, createTestEmailAdapter, type AuthService } from '@flicker/station/auth';
import { createLiveHub, type LiveHub } from '@flicker/station/live';
import { connectLive, type LiveConnection } from '@flicker/station/live/client';
import { defineSyncKind } from '@flicker/station/offline/server';
import { createDinerService } from '@flicker/station/public';
import { createStaffService } from '@flicker/station/staff';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from './app';
import { createFaultWatch } from './health';
import { createApiOffline } from './offline';

vi.setConfig({ testTimeout: 30_000 });

/**
 * Hostile cross-restaurant tests over these parts of the API:
 * REST endpoints, files (menu JPEG photos), owner data export zips,
 * live SSE streams, and offline sync / key issuance. Settings, the activity log, approvals,
 * printed codes and diner visits have their own tests.
 */
const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const ORIGIN = 'https://app.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const PIN = '4829';

/** Minimal valid 24x16 JPEG matching docks/menu/tests/jpeg.ts. */
const VALID_JPEG = Buffer.from(
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVk',
    'VGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8',
    'fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAQABgDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABQAE/8',
    'QAFxAAAwEAAAAAAAAAAAAAAAAAAAMEYf/EABcBAAMBAAAAAAAAAAAAAAAAAAIDBAX/xAAZEQACAwEAAAAAAAAAAAAA',
    'AAAABAECIQP/2gAMAwEAAhEDEQA/AAFyYalyYJrkw0rkwG7AldoNXJhDi5MImljTa5tYf//Z',
  ].join(''),
  'base64',
);

const shopManifest = {
  id: 'shop',
  number: 951,
  name: 'Shop',
  screens: [],
  tables: ['dk_shop_sales'],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  events: { sends: [], consumes: [] },
  settings: {},
  setupQuestions: [],
  offline: { mode: 'full', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
} as const satisfies DockManifest;

const shopDock = defineDock({
  manifest: shopManifest,
  registerRoutes: () => undefined,
  openItems: async () => [],
});

const saleSyncKind = defineSyncKind({
  kind: 'shop.sale.add',
  dockId: 'shop',
  permission: 'orders.take',
  body: z.strictObject({ item: z.string().max(60) }),
  async save({ tx, session, record, staffId }, { item }) {
    await tx.execute(sql`
      INSERT INTO dk_shop_sales (tenant_id, id, item, staff_id)
      VALUES (${session.tenantId}, ${record.id}, ${item}, ${staffId})
    `);
    return undefined;
  },
});

async function loadDock(folder: string): Promise<DockDefinition> {
  const url = new URL(`../../../docks/${folder}/api/index.ts`, import.meta.url);
  const mod = (await import(url.href)) as Record<string, unknown>;
  const found = Object.values(mod).find(
    (v): v is DockDefinition =>
      typeof v === 'object' && v !== null && 'registerRoutes' in v && 'manifest' in v,
  );
  if (found === undefined) throw new Error(`Dock not found in ${folder}`);
  return found;
}

/** Minimal ZIP reader using node:zlib so this test adds no extra dependency. */
function unzipFiles(bytes: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Invalid zip: EOCD not found');
  const entries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let n = 0; n < entries; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid central directory');
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    files.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const controlQuery = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
const dataQuery = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), (c) => c.query(text, values));

let controlDb: Database;
let dataDb: Database;
let adminDb: Database;
let signupDb: Database;
let auth: AuthService;
let live: LiveHub;
let app: ReturnType<typeof createApp>;
const emailAdapter = createTestEmailAdapter();
const logger = createLogger({ write: () => undefined });
const openStreams: LiveConnection[] = [];
let ipSeq = 1;

class Client {
  readonly jar = new Map<string, string>();
  constructor(readonly ip = `198.51.100.${(ipSeq++ % 250) + 1}`) {}

  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async send(
    method: string,
    path: string,
    body?: object | Uint8Array | string,
    extraHeaders: Record<string, string> = {},
  ) {
    const isBinary = body instanceof Uint8Array;
    const isText = typeof body === 'string';
    const bodyId =
      body !== undefined && !isBinary && !isText && 'id' in body && typeof body.id === 'string'
        ? body.id
        : undefined;
    const headers: Record<string, string> = {
      origin: ORIGIN,
      'cf-connecting-ip': this.ip,
      cookie: this.cookieHeader(),
      ...(method !== 'GET' && method !== 'HEAD' ? { 'x-record-id': bodyId ?? randomUUID() } : {}),
      ...(body !== undefined && !isBinary && !isText ? { 'content-type': 'application/json' } : {}),
      ...extraHeaders,
    };
    const payload =
      body === undefined
        ? undefined
        : isBinary
          ? Buffer.from(body)
          : isText
            ? body
            : JSON.stringify(body);
    const res = await app.request(path, {
      method,
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }

  async json<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: object,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const res = await this.send(method, path, body, extraHeaders);
    expect(res.status, `${method} ${path}: ${await res.clone().text()}`).toBeLessThan(300);
    return (await res.json()) as T;
  }
}

interface TenantFixture {
  readonly tenantId: string;
  readonly outletId: string;
  readonly name: string;
  readonly email: string;
  readonly owner: Client;
  readonly till: Client;
  readonly deviceId: string;
  readonly staff: {
    readonly owner: string;
    readonly manager: string;
    readonly cashier: string;
    readonly waiter: string;
  };
  readonly signInRole: (role: keyof TenantFixture['staff']) => Promise<Client>;
}

async function createTenant(label: string): Promise<TenantFixture> {
  const tenantId = randomUUID();
  const outletId = randomUUID();
  const userId = randomUUID();
  const email = `owner-${label.toLowerCase()}-${userId.slice(0, 8)}@example.com`;
  const name = `Hostile-${label}-${tenantId.slice(0, 6)}`;

  await controlQuery(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'active')`, [
    tenantId,
    name,
  ]);
  await controlQuery(
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, $3)`,
    [userId, email, `Owner ${label}`],
  );
  await controlQuery(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
    tenantId,
    userId,
  ]);
  for (const dockId of ['hello', 'menu', 'shop']) {
    await controlQuery(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
       VALUES ($1, $2, true, true)`,
      [tenantId, dockId],
    );
  }
  await dataQuery(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, $3)`, [
    tenantId,
    outletId,
    `Outlet-${label}-${outletId.slice(0, 6)}`,
  ]);

  const owner = new Client();
  await owner.json('POST', '/api/auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No OTP yet');
    return code;
  });
  await owner.json('POST', '/api/auth/email-otp/verify', { email, otp });
  await owner.json('POST', '/api/auth/select-tenant', { tenantId });

  const staffIds = {
    owner: randomUUID(),
    manager: randomUUID(),
    cashier: randomUUID(),
    waiter: randomUUID(),
  };
  for (const [role, id] of Object.entries(staffIds)) {
    await owner.json('POST', '/api/staff', {
      id,
      name: `${label}-${role}`,
      role,
      pin: PIN,
    });
  }

  const till = new Client();
  await till.json('POST', '/api/auth/email-otp/send', { email });
  const tillOtp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined || code === otp) throw new Error('No second OTP yet');
    return code;
  });
  await till.json('POST', '/api/auth/email-otp/verify', { email, otp: tillOtp });
  await till.json('POST', '/api/auth/select-tenant', { tenantId });
  const deviceId = randomUUID();
  await till.json('POST', '/api/devices', { id: deviceId, name: `Till-${label}`, outletId });

  const signInRole = async (role: keyof TenantFixture['staff']) => {
    const c = new Client(till.ip);
    for (const [k, v] of till.jar) c.jar.set(k, v);
    await c.json('POST', '/api/staff-session', { staffId: staffIds[role], pin: PIN });
    return c;
  };

  return { tenantId, outletId, name, email, owner, till, deviceId, staff: staffIds, signInRole };
}

beforeAll(async () => {
  await dataQuery(`
    CREATE TABLE IF NOT EXISTS dk_shop_sales (
      tenant_id uuid NOT NULL,
      id uuid NOT NULL,
      item text NOT NULL,
      staff_id uuid NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
    SELECT app.protect('dk_shop_sales');
    GRANT SELECT, INSERT ON dk_shop_sales TO flicker_app;
  `);

  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  adminDb = openDatabase(cluster.url('flicker_admin', 'control'));
  signupDb = openDatabase(cluster.url('flicker_auth', 'control'));
  auth = createAuthService({
    authDatabaseUrl: cluster.url('flicker_auth', 'control'),
    dataDb,
    secret: SECRET,
    baseUrl: ORIGIN,
    trustedOrigins: [ORIGIN],
    emailAdapter,
    logger,
  });
  const docks = [await loadDock('hello'), await loadDock('menu'), shopDock];
  const databases = { control: controlDb, data: dataDb, admin: adminDb, signup: signupDb };
  const staff = createStaffService({ databases, auth, secret: SECRET });
  const diners = createDinerService({ databases, secret: SECRET });
  const offline = createApiOffline({
    databases,
    auth,
    secret: SECRET,
    docks,
    kinds: [saleSyncKind],
  });
  live = createLiveHub();
  app = createApp({
    databases,
    auth,
    staff,
    diners,
    offline,
    docks,
    live,
    faults: createFaultWatch(logger),
    mail: emailAdapter,
    allowedOrigins: [ORIGIN],
    signedInLimit: 1000,
    logger,
  });
});

afterEach(() => {
  for (const s of openStreams.splice(0)) s.close();
});

afterAll(async () => {
  live.stop();
  await Promise.allSettled([
    controlDb.close(),
    dataDb.close(),
    adminDb.close(),
    signupDb.close(),
    auth.close(),
  ]);
});

describe('hostile cross-restaurant API isolation', () => {
  test('spoofed tenant ids in headers, query, body, and select-tenant never cross tenants', async () => {
    const [a, b] = [await createTenant('A1'), await createTenant('B1')];
    const bNoteId = randomUUID();
    const bNoteTitle = `B-SECRET-${bNoteId.slice(0, 8)}`;
    await b.owner.json('POST', '/api/docks/hello/notes', { id: bNoteId, title: bNoteTitle });

    const spoofHeaders = {
      'x-tenant-id': b.tenantId,
      'x-restaurant-id': b.tenantId,
    };

    // Owner A tries selecting B's tenant.
    expect(
      (await a.owner.send('POST', '/api/auth/select-tenant', { tenantId: b.tenantId })).status,
    ).toBe(403);

    // Owner A tries reading B's notes/staff/devices/settings with spoofed headers and query.
    const aNotesByHeader = await a.owner.json<{ notes: { id: string; title: string }[] }>(
      'GET',
      '/api/docks/hello/notes',
      undefined,
      spoofHeaders,
    );
    expect(JSON.stringify(aNotesByHeader)).not.toContain(bNoteTitle);
    const aNotesByQuery = await a.owner.send(
      'GET',
      `/api/docks/hello/notes?tenantId=${b.tenantId}&tenant_id=${b.tenantId}`,
      undefined,
      spoofHeaders,
    );
    expect([200, 400]).toContain(aNotesByQuery.status);
    if (aNotesByQuery.status === 200) {
      expect(await aNotesByQuery.text()).not.toContain(bNoteTitle);
    }

    const aStaff = await a.owner.json<{ staff: { id: string }[] }>(
      'GET',
      `/api/staff?tenantId=${b.tenantId}`,
      undefined,
      spoofHeaders,
    );
    expect(aStaff.staff.map((s) => s.id)).not.toContain(b.staff.waiter);

    // Owner A tries mutating B's staff and removing B's device.
    expect(
      (
        await a.owner.send(
          'PATCH',
          `/api/staff/${b.staff.waiter}`,
          { name: 'Tampered', role: 'owner' },
          spoofHeaders,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await a.owner.send(
          'POST',
          `/api/devices/${b.deviceId}/remove`,
          { tenantId: b.tenantId },
          spoofHeaders,
        )
      ).status,
    ).toBe(404);

    // Owner A tries reading/modifying B's customer record.
    const bCustomer = await b.owner.json<{ id: string }>('POST', '/api/customers', {
      id: randomUUID(),
      name: `Cust-${b.tenantId.slice(0, 6)}`,
      phone: '+919876500111',
    });
    expect(
      (await a.owner.send('GET', `/api/customers/${bCustomer.id}`, undefined, spoofHeaders)).status,
    ).toBe(404);
    expect(
      (
        await a.owner.send(
          'PATCH',
          `/api/customers/${bCustomer.id}`,
          { name: 'Hijacked' },
          spoofHeaders,
        )
      ).status,
    ).toBe(404);
    const searchWithBodySpoof = await a.owner.send(
      'POST',
      '/api/customers/search',
      { text: '9876500111', tenantId: b.tenantId },
      spoofHeaders,
    );
    expect(searchWithBodySpoof.status).toBe(400);
    const searchFromA = await a.owner.json<{ customers: { id: string }[] }>(
      'POST',
      '/api/customers/search',
      { text: '9876500111' },
      spoofHeaders,
    );
    expect(searchFromA.customers).toEqual([]);
    const searchFromB = await b.owner.json<{ customers: { id: string }[] }>(
      'POST',
      '/api/customers/search',
      { text: '9876500111' },
    );
    expect(searchFromB.customers.map((c) => c.id)).toContain(bCustomer.id);
    expect((await b.owner.send('GET', `/api/customers/${bCustomer.id}`)).status).toBe(200);

    // Confirm B's records are completely intact.
    const bStaff = await b.owner.json<{ staff: { id: string; name: string }[] }>(
      'GET',
      '/api/staff',
    );
    expect(bStaff.staff.find((s) => s.id === b.staff.waiter)?.name).toBe('B1-waiter');
    const bDevices = await b.owner.json<{ devices: { id: string; removedAt: string | null }[] }>(
      'GET',
      '/api/devices',
    );
    expect(bDevices.devices.find((d) => d.id === b.deviceId)?.removedAt).toBeNull();
  });

  test('owners, staff, and strangers cannot reach platform admin routes', async () => {
    const a = await createTenant('A2');
    const waiter = await a.signInRole('waiter');
    const manager = await a.signInRole('manager');
    for (const actor of [new Client(), a.owner, manager, waiter]) {
      for (const path of [
        '/api/admin/me',
        '/api/admin/home',
        '/api/admin/requests',
        '/api/admin/restaurants',
        '/api/admin/team',
        '/api/admin/prices',
        '/api/admin/health',
      ]) {
        const res = await actor.send('GET', path);
        expect([401, 403], `${path}`).toContain(res.status);
      }
    }
  });
});

describe('hostile cross-restaurant file (photo) isolation', () => {
  test('tenant A cannot read tenant B photos; fake/traversal/wrong-type uploads are refused', async () => {
    const [a, b] = [await createTenant('AF'), await createTenant('BF')];
    const upload = await b.owner.send('POST', '/api/docks/menu/photos', VALID_JPEG, {
      'content-type': 'image/jpeg',
    });
    expect(upload.status).toBe(200);
    const { id: bPhotoId } = (await upload.json()) as { id: string };

    // B reads its own photo with strict sandbox/private headers.
    const ownPhoto = await b.owner.send('GET', `/api/docks/menu/photos/${bPhotoId}`);
    expect(ownPhoto.status).toBe(200);
    expect(ownPhoto.headers.get('content-type')).toBe('image/jpeg');
    expect(ownPhoto.headers.get('cache-control')).toContain('private');
    expect(ownPhoto.headers.get('content-security-policy')).toContain('sandbox');
    expect(ownPhoto.headers.get('x-content-type-options')).toBe('nosniff');

    // A (owner, manager, waiter) tries reading B's photo, even with spoofed headers/query.
    const getActors: (() => Promise<Client>)[] = [
      async () => a.owner,
      () => a.signInRole('manager'),
      () => a.signInRole('waiter'),
    ];
    for (const getActor of getActors) {
      const actor = await getActor();
      const res = await actor.send(
        'GET',
        `/api/docks/menu/photos/${bPhotoId}?tenantId=${b.tenantId}`,
        undefined,
        { 'x-tenant-id': b.tenantId },
      );
      expect(res.status).toBe(404);
    }

    // Stranger cannot read B's photo.
    expect((await new Client().send('GET', `/api/docks/menu/photos/${bPhotoId}`)).status).toBe(401);

    // Malformed / traversal ids and fake/HTML/wrong-MIME/oversized payloads are refused.
    for (const badId of ['..', '%2e%2e%2fetc%2fpasswd', 'not-a-uuid']) {
      const res = await a.owner.send('GET', `/api/docks/menu/photos/${badId}`);
      expect([400, 404], badId).toContain(res.status);
    }
    expect(
      (
        await a.owner.send('POST', '/api/docks/menu/photos', '<html><script>alert(1)</script>', {
          'content-type': 'image/jpeg',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await a.owner.send('POST', '/api/docks/menu/photos', VALID_JPEG, {
          'content-type': 'text/html',
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await a.owner.send('POST', '/api/docks/menu/photos', Buffer.alloc(62_000), {
          'content-type': 'image/jpeg',
        })
      ).status,
    ).toBe(413);
  });
});

describe('hostile cross-restaurant export isolation', () => {
  test('owner export zip holds only own rows and photos, and refuses non-owners', async () => {
    const [a, b] = [await createTenant('AE'), await createTenant('BE')];

    const aPhoto = await a.owner.json<{ id: string }>(
      'POST',
      '/api/docks/menu/photos',
      VALID_JPEG,
      {
        'content-type': 'image/jpeg',
      },
    );
    const bPhoto = await b.owner.json<{ id: string }>(
      'POST',
      '/api/docks/menu/photos',
      VALID_JPEG,
      {
        'content-type': 'image/jpeg',
      },
    );
    const bNoteMarker = `EXPORT-SECRET-B-${randomUUID()}`;
    await b.owner.json('POST', '/api/docks/hello/notes', {
      id: randomUUID(),
      title: bNoteMarker,
    });
    await b.owner.json('POST', '/api/customers', {
      id: randomUUID(),
      name: `B-CUST-${b.tenantId.slice(0, 6)}`,
      phone: '+919876543210',
    });
    const aNoteMarker = `EXPORT-MINE-A-${randomUUID()}`;
    await a.owner.json('POST', '/api/docks/hello/notes', {
      id: randomUUID(),
      title: aNoteMarker,
    });

    // Non-owners and unauthenticated callers are refused.
    expect((await new Client().send('POST', '/api/export')).status).toBe(401);
    expect((await (await a.signInRole('manager')).send('POST', '/api/export')).status).toBe(403);
    expect((await (await a.signInRole('waiter')).send('POST', '/api/export')).status).toBe(403);

    // Owner A tries spoofing B in query, body, and headers.
    const res = await a.owner.send(
      'POST',
      `/api/export?tenantId=${b.tenantId}`,
      { tenantId: b.tenantId, tenant_id: b.tenantId },
      { 'x-tenant-id': b.tenantId },
    );
    expect(res.status).toBe(200);
    const files = unzipFiles(new Uint8Array(await res.arrayBuffer()));
    const names = [...files.keys()];
    expect(names).toContain(`photos/${aPhoto.id}.jpeg`);
    expect(names).not.toContain(`photos/${bPhoto.id}.jpeg`);

    const allText = [...files.entries()]
      .filter(([name]) => !name.endsWith('.jpeg'))
      .map(([, buf]) => buf.toString('utf8'))
      .join('\n');
    expect(allText).toContain(aNoteMarker);
    for (const forbidden of [
      b.tenantId,
      b.outletId,
      b.name,
      b.email,
      b.deviceId,
      b.staff.owner,
      b.staff.manager,
      b.staff.cashier,
      b.staff.waiter,
      bPhoto.id,
      bNoteMarker,
      `B-CUST-${b.tenantId.slice(0, 6)}`,
      '9876543210',
    ]) {
      expect(allText, forbidden).not.toContain(forbidden);
    }
  });
});

describe('hostile cross-restaurant live update isolation', () => {
  test('spoofed Last-Event-ID and tenant headers never leak another tenant’s notices', async () => {
    const [a, b] = [await createTenant('AL'), await createTenant('BL')];
    const seenA: { reloads: number; notices: unknown[]; rawLastId?: string } = {
      reloads: 0,
      notices: [],
    };
    const seenB: { reloads: number; notices: unknown[] } = { reloads: 0, notices: [] };

    const openLive = (client: Client, target: { reloads: number; notices: unknown[] }) => {
      const conn = connectLive({
        url: `${ORIGIN}/api/live`,
        onReload: () => {
          target.reloads += 1;
        },
        onChange: (notices) => {
          target.notices.push(...notices);
        },
        onSignedOut: () => undefined,
        firstRetryMs: 20,
        fetch: (_, init) => {
          const headers = new Headers(init?.headers);
          headers.set('cookie', client.cookieHeader());
          headers.set('x-tenant-id', a.tenantId);
          return Promise.resolve(
            app.request(`/api/live?tenantId=${a.tenantId}`, {
              headers,
              ...(init?.signal ? { signal: init.signal } : {}),
            }),
          );
        },
      });
      openStreams.push(conn);
    };

    openLive(a.owner, seenA);
    openLive(b.owner, seenB);
    await vi.waitFor(() => expect([seenA.reloads, seenB.reloads]).toEqual([1, 1]));

    await a.owner.json('POST', '/api/docks/hello/disable', { confirm: true });
    await a.owner.json('POST', '/api/docks/hello/enable', {});
    await vi.waitFor(() => expect(seenA.notices.length).toBeGreaterThanOrEqual(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(seenB.notices).toEqual([]);

    // Capture a live event ID directly from A's stream and replay it as B.
    const aStream = await a.owner.send('GET', '/api/live');
    expect(aStream.status).toBe(200);
    const reader = aStream.body?.getReader();
    const dec = new TextDecoder();
    let collected = '';
    if (reader) {
      for (let i = 0; i < 5 && !/^id: /m.test(collected); i++) {
        const { done, value } = await reader.read();
        if (done) break;
        collected += dec.decode(value);
      }
      await reader.cancel();
    }
    const aEventId = /^id: (.+)$/m.exec(collected)?.[1];
    expect(aEventId).toBeTruthy();

    const bReplay = await b.owner.send('GET', '/api/live', undefined, {
      'last-event-id': aEventId ?? '',
      'x-tenant-id': a.tenantId,
    });
    expect(bReplay.status).toBe(200);
    const bReader = bReplay.body?.getReader();
    let bChunk = '';
    if (bReader) {
      for (let i = 0; i < 5 && !bChunk.includes('event:'); i++) {
        const { done, value } = await bReader.read();
        if (done) break;
        bChunk += dec.decode(value);
      }
      await bReader.cancel();
    }
    expect(bChunk).toContain('event: reload');
    expect(bChunk).not.toContain('switches');

    // Unauthenticated callers cannot open live stream.
    expect((await new Client().send('GET', '/api/live')).status).toBe(401);
  });
});

describe('hostile cross-restaurant offline sync isolation', () => {
  test('forged tenantId, stolen pass, foreign staffId, and shared record ids cannot cross tenants', async () => {
    const [a, b] = [await createTenant('AO'), await createTenant('BO')];
    const cashierA = await a.signInRole('cashier');
    const cashierB = await b.signInRole('cashier');

    const startA = await cashierA.json<{ pass: string; storeKey: string; staffId: string }>(
      'POST',
      '/api/offline/start',
      { tenantId: b.tenantId, deviceId: b.deviceId },
      { 'x-tenant-id': b.tenantId },
    );
    const startB = await cashierB.json<{ pass: string; storeKey: string; staffId: string }>(
      'POST',
      '/api/offline/start',
    );
    expect(startA.storeKey).not.toBe(startB.storeKey);
    expect(startA.staffId).toBe(a.staff.cashier);

    const sharedRecordId = randomUUID();
    const nowIso = new Date().toISOString();

    // B saves a legitimate record using sharedRecordId.
    const legB = await b.till.json<{ results: { id: string; status: string }[] }>(
      'POST',
      '/api/sync',
      {
        tenantId: b.tenantId,
        records: [
          {
            id: sharedRecordId,
            kind: 'shop.sale.add',
            madeAt: nowIso,
            pass: startB.pass,
            body: JSON.stringify({ item: 'B-only-dosa' }),
          },
        ],
      },
    );
    expect(legB.results).toEqual([{ id: sharedRecordId, status: 'saved' }]);

    // 1. A submits B's tenantId in body -> 409 CONFLICT.
    expect(
      (
        await a.till.send('POST', '/api/sync', {
          tenantId: b.tenantId,
          records: [
            {
              id: randomUUID(),
              kind: 'shop.sale.add',
              madeAt: nowIso,
              pass: startB.pass,
              body: JSON.stringify({ item: 'cross-tenant' }),
            },
          ],
        })
      ).status,
    ).toBe(409);

    // 2. A submits B's pass under A's tenantId -> refused, never saved!
    const stolenPass = await a.till.json<{ results: { id: string; status: string }[] }>(
      'POST',
      '/api/sync',
      {
        tenantId: a.tenantId,
        records: [
          {
            id: randomUUID(),
            kind: 'shop.sale.add',
            madeAt: nowIso,
            pass: startB.pass,
            body: JSON.stringify({ item: 'stolen-pass' }),
          },
        ],
      },
    );
    expect(stolenPass.results[0]?.status).toBe('refused');

    // 3. A submits a record using the SAME record.id as B -> saved ONLY in A, B untouched!
    const sameId = await a.till.json<{ results: { id: string; status: string }[] }>(
      'POST',
      '/api/sync',
      {
        tenantId: a.tenantId,
        records: [
          {
            id: sharedRecordId,
            kind: 'shop.sale.add',
            madeAt: nowIso,
            pass: startA.pass,
            body: JSON.stringify({ item: 'A-own-idli' }),
          },
        ],
      },
    );
    expect(sameId.results).toEqual([{ id: sharedRecordId, status: 'saved' }]);

    // Verify DB rows strictly match their own tenants.
    const rowsA = await dataDb.withTenant({ tenantId: a.tenantId }, (tx) =>
      tx.execute(sql`SELECT id, item, staff_id FROM dk_shop_sales`),
    );
    const rowsB = await dataDb.withTenant({ tenantId: b.tenantId }, (tx) =>
      tx.execute(sql`SELECT id, item, staff_id FROM dk_shop_sales`),
    );
    expect(rowsA.rows).toEqual([
      { id: sharedRecordId, item: 'A-own-idli', staff_id: a.staff.cashier },
    ]);
    expect(rowsB.rows).toEqual([
      { id: sharedRecordId, item: 'B-only-dosa', staff_id: b.staff.cashier },
    ]);

    // 4. Unauthenticated / non-device callers cannot sync.
    expect(
      (await new Client().send('POST', '/api/sync', { tenantId: a.tenantId, records: [] })).status,
    ).toBe(401);
  });
});
