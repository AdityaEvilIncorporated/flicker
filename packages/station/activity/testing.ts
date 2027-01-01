import { randomUUID } from 'node:crypto';
import { data, openDatabase } from '@flicker/db';
import { withClient, type TestCluster } from '@flicker/db/testing';
import type { AuthSessionInfo } from '../auth';
import { createStationApp, type StationOptions } from '../src/app';
import { createLogger } from '../src/logger';
import { createStaffService } from '../staff/service';

const ORIGIN = 'https://app.flicker.example.com';
const PINS = { owner: '2580', manager: '7391', waiter: '6174' } as const;

/** Restaurants with people signed in, for tests of the activity log and the download. */
export function createTestRestaurants(
  cluster: TestCluster,
  options: Pick<StationOptions, 'largerBodies'> = {},
) {
  const control = openDatabase(cluster.url('flicker_app', 'control'));
  const dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  const sessions = new Map<string, AuthSessionInfo>();
  const app = createStationApp({
    ...options,
    allowedOrigins: [ORIGIN],
    logger: createLogger({ write: () => undefined }),
    rateLimit: { limit: 100_000 },
  });
  const staff = createStaffService({
    databases: { control, data: dataDb },
    // Email sign-ins, stood in for by a header. The real ones are used in apps/api.
    auth: {
      readSession: async (c) => sessions.get(c.req.header('x-email-session') ?? '') ?? null,
      endSession: async (c) => void sessions.delete(c.req.header('x-email-session') ?? ''),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  staff.mount(app);

  function browser(emailSession?: string, atOutlet?: string) {
    const jar = new Map<string, string>();
    /** Give the same `recordId` twice to send something again, as a device does. */
    const send = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await app.request(path, {
        method,
        headers: {
          origin: ORIGIN,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          'x-record-id': recordId ?? (body as { id?: string } | undefined)?.id ?? randomUUID(),
          ...(body !== undefined
            ? { 'content-type': body instanceof Blob ? body.type : 'application/json' }
            : {}),
          ...(emailSession !== undefined ? { 'x-email-session': emailSession } : {}),
          ...(atOutlet !== undefined ? { 'x-outlet': atOutlet } : {}),
        },
        ...(body !== undefined ? { body: body instanceof Blob ? body : JSON.stringify(body) } : {}),
      });
      for (const header of res.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
      return res;
    };
    return { send };
  }
  type Browser = ReturnType<typeof browser>;

  /** A new one, or people and devices for one that something else filled. */
  async function restaurant(filled?: { readonly tenantId: string; readonly outletId: string }) {
    const { tenantId, outletId } = filled ?? { tenantId: randomUUID(), outletId: randomUUID() };
    const userId = randomUUID();
    if (filled === undefined) {
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [tenantId]),
      );
      await dataDb.withTenant({ tenantId }, async (tx) => {
        await tx.insert(data.outlets).values({ tenantId, id: outletId, name: 'Main' });
      });
    }
    const byEmail = (key: string = randomUUID(), atOutlet?: string): Browser => {
      sessions.set(key, {
        sessionId: key,
        userId,
        accountKind: 'owner',
        twoFactorEnabled: false,
        twoFactorVerified: true,
        activeTenantId: tenantId,
        createdAt: new Date(),
        sharedDevice: false,
      });
      return browser(key, atOutlet);
    };
    /** The header `x-email-session` with this signs in as the owner. */
    const ownerKey = randomUUID();
    const owner = byEmail(ownerKey);
    const people = { owner: randomUUID(), manager: randomUUID(), waiter: randomUUID() };
    const must = async (work: Promise<Response>) => {
      const res = await work;
      if (!res.ok) throw new Error(`Setting up failed: ${await res.text()}`);
    };
    for (const role of ['owner', 'manager', 'waiter'] as const) {
      await must(
        owner.send('POST', '/api/staff', {
          id: people[role],
          name: `The ${role}`,
          role,
          pin: PINS[role],
        }),
      );
    }
    /** A shared device with this person signed in by PIN. */
    const till = async (role: keyof typeof PINS, name = `Till ${role}`) => {
      const device = byEmail();
      const id = randomUUID();
      await must(device.send('POST', '/api/devices', { id, name, outletId }));
      await must(
        device.send('POST', '/api/staff-session', { staffId: people[role], pin: PINS[role] }),
      );
      return { ...device, id };
    };
    /** One more outlet, with the owner at work in it and a manager who belongs to it alone. */
    const openOutlet = async (name = 'Second') => {
      const id = randomUUID();
      await dataDb.withTenant({ tenantId }, async (tx) => {
        await tx.insert(data.outlets).values({ tenantId, id, name });
      });
      const staffId = randomUUID();
      const person = { id: staffId, name: `The manager of ${name}`, role: 'manager', pin: '4826' };
      await must(owner.send('POST', '/api/staff', { ...person, outletId: id }));
      const device = byEmail();
      const deviceId = randomUUID();
      await must(
        device.send('POST', '/api/devices', { id: deviceId, name: `Till ${name}`, outletId: id }),
      );
      await must(device.send('POST', '/api/staff-session', { staffId, pin: '4826' }));
      return {
        outletId: id,
        owner: byEmail(randomUUID(), id),
        manager: { ...device, id: deviceId, staffId },
      };
    };
    return { tenantId, userId, outletId, people, owner, ownerKey, byEmail, till, openOutlet };
  }

  return {
    app,
    staff,
    dataDb,
    databases: { control, data: dataDb },
    pins: PINS,
    restaurant,
    close: () => Promise.allSettled([control.close(), dataDb.close()]),
  };
}
