import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { mountExport } from '../export';
import { logDockSwitch, mountActivity, recordActivity } from './index';
import { createTestRestaurants } from './testing';

// PIN checks are slow on purpose.
vi.setConfig({ testTimeout: 20_000 });

const cluster = testDatabases();
let world: ReturnType<typeof createTestRestaurants>;
beforeAll(() => {
  world = createTestRestaurants(cluster);
  mountActivity(world.app, world);
  mountExport(world.app, world);
  for (const change of ['enable', 'disable']) {
    world.app.post(
      `/api/docks/:dockId/${change}`,
      world.staff.requireStaff('docks.manage'),
      logDockSwitch(world.dataDb, ['menu', 'kitchen'], change === 'enable'),
      (c) => c.json({}, c.req.param('dockId') === 'kitchen' ? 409 : 200),
    );
  }
});
afterAll(() => world.close());

interface Entry {
  id: string;
  at: string;
  by: { kind: string; staffId: string | null; name: string | null };
  approvedBy: { staffId: string; name: string } | null;
  device: { id: string; name: string } | null;
  action: string;
  recordId: string | null;
  amountPaise: number | null;
  details: Record<string, unknown>;
}
type Sender = { send(method: string, path: string, body?: unknown): Promise<Response> };
const read = async (who: Sender, query = '') => {
  const res = await who.send('GET', `/api/activity${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { entries: Entry[]; next: string | null };
};
const ok = async (work: Promise<Response>) => expect((await work).ok).toBe(true);
/** Rows as text, without ids and times: their digits are random and may happen to match a PIN. */
const withoutChance = (rows: Record<string, unknown>[]) =>
  JSON.stringify(rows.map((row) => ({ ...row, at: null }))).replace(
    /"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"/g,
    '"id"',
  );
const superuser = (sql: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(sql, values)).rows);

describe('what is logged', () => {
  /** Changes that need no entry, each with the reason. Anything else must be in `LOGGED`. */
  const NOT_LOGGED = new Map([
    ['POST /api/staff-session', 'every sign-in is already kept in staff_sessions'],
    ['POST /api/staff-session/lock', 'the end of a sign-in is kept there too'],
    ['POST /api/device-codes', 'only shows a code: the device it adds is logged'],
    ['POST /api/staff-session/touch', 'changes nothing but the time last seen'],
  ]);
  const LOGGED = new Map([
    ['POST /api/staff', 'staff.added'],
    ['PATCH /api/staff/:id', 'staff.changed'],
    ['POST /api/staff/owner-pin', 'staff.owner_pin_reset'],
    ['POST /api/staff-session/pin', 'staff.own_pin_changed'],
    ['POST /api/approvals', 'staff.approval_given'],
    ['POST /api/devices', 'device.added'],
    ['POST /api/devices/join', 'device.added'],
    ['PATCH /api/devices/:id', 'device.changed'],
    ['POST /api/devices/:id/remove', 'device.removed'],
    ['POST /api/docks/:dockId/enable', 'dock.switched'],
    ['POST /api/docks/:dockId/disable', 'dock.switched'],
    ['POST /api/export', 'export.started'],
  ]);

  test('no address that changes something is forgotten', () => {
    const changing = world.app.routes
      .filter((r) => !['GET', 'ALL'].includes(r.method))
      .map((r) => `${r.method} ${r.path}`);
    expect([...new Set(changing)].sort()).toEqual([...LOGGED.keys(), ...NOT_LOGGED.keys()].sort());
  });

  test('each action leaves one entry that says who, where and what', async () => {
    const { owner, people, till, byEmail, tenantId, userId } = await world.restaurant();
    const manager = await till('manager');
    const waiter = await till('waiter');
    const spare = await till('waiter', 'Spare');
    const added = randomUUID();
    const name = 'Typed Name 5521';
    const recordId = randomUUID();
    const approval = randomUUID();

    await ok(owner.send('POST', '/api/staff', { id: added, name, role: 'waiter', pin: '8264' }));
    await ok(owner.send('PATCH', `/api/staff/${added}`, { name: `${name} b`, role: 'cashier' }));
    await ok(manager.send('PATCH', `/api/staff/${added}`, { pin: '9143', active: false }));
    await ok(
      waiter.send('POST', '/api/approvals', {
        id: approval,
        staffId: people.manager,
        pin: world.pins.manager,
        action: 'bills.void',
        recordId,
        amountPaise: 14_000,
      }),
    );
    await ok(
      waiter.send('POST', '/api/staff-session/pin', {
        currentPin: world.pins.waiter,
        newPin: '5938',
      }),
    );
    await ok(
      manager.send('PATCH', `/api/devices/${spare.id}`, { name: 'Bar', idleLockMinutes: 9 }),
    );
    await ok(manager.send('POST', `/api/devices/${spare.id}/remove`));
    await ok(manager.send('POST', `/api/docks/menu/disable`));
    await ok(
      byEmail().send('POST', '/api/staff/owner-pin', { staffId: people.owner, pin: '3690' }),
    );
    await ok(owner.send('POST', '/api/export'));

    const all = (await read(manager)).entries.reverse();
    const byManager = { kind: 'staff', staffId: people.manager, name: 'The manager' };
    const byWaiter = { kind: 'staff', staffId: people.waiter, name: 'The waiter' };
    const byOwner = { kind: 'owner', staffId: null, name: null };
    const managerTill = { id: manager.id, name: 'Till manager' };
    const waiterTill = { id: waiter.id, name: 'Till waiter' };
    // Three people and three devices were added while setting up.
    expect(all.slice(0, 6).map((e) => e.action)).toEqual([
      ...Array(3).fill('staff.added'),
      ...Array(3).fill('device.added'),
    ]);
    expect(all.slice(6).map((e) => ({ ...e, id: '', at: '' }))).toEqual(
      [
        { by: byOwner, action: 'staff.added', recordId: added, details: { role: 'waiter' } },
        {
          by: byOwner,
          action: 'staff.changed',
          recordId: added,
          details: { nameChanged: true, roleFrom: 'waiter', roleTo: 'cashier' },
        },
        {
          by: byManager,
          device: managerTill,
          action: 'staff.changed',
          recordId: added,
          details: { pinChanged: true, active: false },
        },
        {
          by: byWaiter,
          device: waiterTill,
          approvedBy: { staffId: people.manager, name: 'The manager' },
          action: 'staff.approval_given',
          recordId,
          amountPaise: 14_000,
          details: { approval, for: 'bills.void' },
        },
        {
          by: byWaiter,
          device: waiterTill,
          action: 'staff.own_pin_changed',
          recordId: people.waiter,
        },
        {
          by: byManager,
          device: managerTill,
          action: 'device.changed',
          recordId: spare.id,
          details: { nameChanged: true, lockFrom: 5, lockTo: 9 },
        },
        { by: byManager, device: managerTill, action: 'device.removed', recordId: spare.id },
        {
          by: byManager,
          device: managerTill,
          action: 'dock.switch_asked',
          details: { dock: 'menu', on: false },
        },
        {
          by: byManager,
          device: managerTill,
          action: 'dock.switched',
          details: { dock: 'menu', on: false },
        },
        { by: byOwner, action: 'staff.owner_pin_reset', recordId: people.owner },
        { by: byOwner, action: 'export.started' },
      ].map((e) => ({
        id: '',
        at: '',
        approvedBy: null,
        device: null,
        recordId: null,
        amountPaise: null,
        details: {},
        ...e,
      })),
    );

    // Nothing that somebody typed is in the table itself, and the email owner is known by id.
    const rows = await superuser('SELECT * FROM activity_log WHERE tenant_id = $1', [tenantId]);
    const typed = /Typed Name|Bar|8264|9143|5938|3690/;
    expect(withoutChance(rows)).not.toMatch(typed);
    // The check itself still sees a PIN, alone or inside other text.
    for (const details of [{ pin: '8264' }, { note: 'x8264y' }, { pin: 8264 }]) {
      expect(withoutChance([...rows, { ...rows[0], details }])).toMatch(typed);
    }
    expect(rows.filter((r) => r.actor_kind === 'owner').every((r) => r.user_id === userId)).toBe(
      true,
    );
  });

  test('a change that is refused or undone leaves no entry', async () => {
    const { owner, people, till } = await world.restaurant();
    const manager = await till('manager');
    const waiter = await till('waiter');
    const before = (await read(owner)).entries.length;
    const lastOwner = await owner.send('PATCH', `/api/staff/${people.owner}`, { active: false });
    expect(lastOwner.status).toBe(409);
    // This one fails in the database, after the row was changed.
    const sameName = await manager.send('PATCH', `/api/devices/${waiter.id}`, {
      name: 'Till manager',
    });
    expect(sameName.status).toBe(409);
    expect((await waiter.send('POST', '/api/docks/menu/enable')).status).toBe(403);
    expect((await manager.send('POST', '/api/docks/typed-by-hand/enable')).status).toBe(404);
    expect((await read(owner)).entries).toHaveLength(before);
  });

  test('setting up a device again, which shuts out the first browser, is logged', async () => {
    const { byEmail, outletId, owner } = await world.restaurant();
    const device = { id: randomUUID(), name: 'Till', outletId };
    const [first, second] = [byEmail(), byEmail()];
    await ok(first.send('POST', '/api/devices', device));
    await ok(second.send('POST', '/api/devices', device));
    expect((await first.send('GET', '/api/device')).status).toBe(401);
    await ok(second.send('GET', '/api/device'));
    const { entries } = await read(owner);
    expect(entries.filter((e) => e.recordId === device.id).map((e) => e.action)).toEqual([
      'device.set_up_again',
      'device.added',
    ]);
  });

  test('sending the same new person twice is logged once', async () => {
    const { owner } = await world.restaurant();
    const body = { id: randomUUID(), name: 'Ravi', role: 'waiter', pin: '8264' };
    await ok(owner.send('POST', '/api/staff', body));
    await ok(owner.send('POST', '/api/staff', body));
    const { entries } = await read(owner);
    expect(entries.filter((e) => e.recordId === body.id)).toHaveLength(1);
  });

  test('a dock switch that does not go through shows only that it was asked for', async () => {
    const { owner } = await world.restaurant();
    expect((await owner.send('POST', '/api/docks/kitchen/disable')).status).toBe(409);
    const [newest] = (await read(owner)).entries;
    expect(newest).toMatchObject({ action: 'dock.switch_asked', details: { dock: 'kitchen' } });
  });

  test('details refuse what a person may have typed, without repeating it', async () => {
    const { tenantId } = await world.restaurant();
    const add = (details: Record<string, string>) =>
      world.dataDb.withTenant({ tenantId }, (tx) =>
        recordActivity(tx, { kind: 'platform', tenantId }, { action: 'dock.approved', details }),
      );
    await add({ dock: 'menu' });
    await add({ id: randomUUID(), series: 'AB', for: 'bills.void' });
    for (const typed of [
      'Asha +91 98765',
      'Ramesh',
      '9876543210',
      '2580',
      '+919876543210',
      'A.Sharma',
    ]) {
      const error = await add({ note: typed }).catch((e: Error) => e);
      expect(String(error)).toContain('note');
      expect(String(error)).not.toContain(typed);
    }
  });
});

describe('the log cannot be changed', () => {
  test('not by the app, and not by the owner of the table', async () => {
    const { tenantId } = await world.restaurant();
    for (const role of ['flicker_app', 'flicker_owner'] as const) {
      for (const statement of [
        `UPDATE activity_log SET action = 'staff.hidden'`,
        'DELETE FROM activity_log',
        'TRUNCATE activity_log',
      ]) {
        await withClient(cluster.url(role, 'data'), async (c) => {
          await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
          expect((await c.query('SELECT 1 FROM activity_log')).rowCount).toBe(3);
          await expect(c.query(statement), `${role}: ${statement}`).rejects.toMatchObject({
            code: '42501',
          });
        });
      }
    }
  });

  test('an entry cannot be given another time', async () => {
    const { tenantId } = await world.restaurant();
    const id = randomUUID();
    await withClient(cluster.url('flicker_app', 'data'), async (c) => {
      await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      const { rows } = await c.query<{ ok: boolean }>(
        `INSERT INTO activity_log (tenant_id, id, at, actor_kind, action)
         VALUES ($1, $2, '2020-01-01', 'platform', 'dock.approved')
         RETURNING at > now() - interval '1 minute' AS ok`,
        [tenantId, id],
      );
      expect(rows).toEqual([{ ok: true }]);
    });
  });
});

describe('reading the log', () => {
  /** Entries at chosen times, which only the superuser can make by switching the rules off. */
  const fill = (tenantId: string, at: string, action: string, count = 1) =>
    withClient(cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN; ALTER TABLE activity_log DISABLE TRIGGER stamp');
      await c.query(
        `INSERT INTO activity_log (tenant_id, at, actor_kind, action)
         SELECT $1, $2, 'platform', $3 FROM generate_series(1, $4)`,
        [tenantId, at, action, count],
      );
      await c.query('ALTER TABLE activity_log ENABLE TRIGGER stamp; COMMIT');
    });

  test('owners and managers only', async () => {
    const { till } = await world.restaurant();
    const waiter = await till('waiter');
    expect((await waiter.send('GET', '/api/activity')).status).toBe(403);
    await read(await till('manager'));
  });

  test('pages lose and repeat nothing, also among entries of the same moment', async () => {
    const { tenantId, owner } = await world.restaurant();
    await fill(tenantId, '2026-01-05T10:00:00.123456Z', 'bills.void', 120);
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const page: { entries: Entry[]; next: string | null } = await read(
        owner,
        after === null ? '' : `?after=${after}`,
      );
      expect(page.entries.length).toBeLessThanOrEqual(50);
      seen.push(...page.entries.map((e) => e.id));
      after = page.next;
    } while (after !== null);
    expect(seen).toHaveLength(123);
    expect(new Set(seen).size).toBe(123);
  });

  test('days are days in India, and filters pick their kind', async () => {
    const { tenantId, owner } = await world.restaurant();
    await fill(tenantId, '2026-01-04T18:29:59Z', 'discounts.give'); // 4 Jan, 23:59:59
    await fill(tenantId, '2026-01-04T18:30:00Z', 'bills.void'); // 5 Jan, 00:00
    await fill(tenantId, '2026-01-05T18:29:59Z', 'device.changed'); // 5 Jan, 23:59:59
    const actions = async (query: string) =>
      (await read(owner, query)).entries.map((e) => e.action);
    expect(await actions('?from=2026-01-05&to=2026-01-05')).toEqual([
      'device.changed',
      'bills.void',
    ]);
    expect(await actions('?to=2026-01-04')).toEqual(['discounts.give']);
    expect(await actions('?group=voids')).toEqual(['bills.void']);
    expect(await actions('?group=discounts')).toEqual(['discounts.give']);
    expect(await actions('?group=devices')).toEqual(['device.changed']);
    expect(await actions('?group=staff')).toHaveLength(3);
    expect(await actions('?group=approved')).toEqual([]);
    for (const bad of [
      '?from=yesterday',
      '?from=0000-01-01',
      '?group=all',
      '?after=1',
      '?tenantId=x',
    ]) {
      expect((await owner.send('GET', `/api/activity${bad}`)).status).toBe(400);
    }
  });

  test('another restaurant’s entries are never shown, also not through a page link', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const theirs = (await read(b.owner)).entries;
    expect(theirs).toHaveLength(3);
    const mine = (await read(a.owner)).entries;
    expect(mine).toHaveLength(3);
    expect(mine.filter((e) => theirs.some((t) => t.id === e.id))).toEqual([]);
    expect((await read(a.owner, `?after=${theirs[0]?.id}`)).entries).toEqual([]);
    expect((await read(a.owner, `?staffId=${b.people.owner}`)).entries).toEqual([]);
  });
});
