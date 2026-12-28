import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase, type Database } from '@flicker/db';
import { schemaDrift, testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { createLogger, createStationApp } from '@flicker/station';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { helloDock } from '../api/index';
import { dkHelloNotes } from '../db/schema';

const migrationsDir = fileURLToPath(new URL('../db/migrations', import.meta.url));
const cluster = testDatabases({ extraDataMigrationDirs: [migrationsDir] });

const ORIGIN = 'https://app.flicker.example.com';
const TENANT_A = randomUUID();
const TENANT_B = randomUUID();

let controlDb: Database;
let dataDb: Database;

async function setDockControl(dockId: string, emergencyStopped: boolean): Promise<void> {
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO dock_controls (dock_id, emergency_stopped, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (dock_id)
       DO UPDATE SET emergency_stopped = EXCLUDED.emergency_stopped, updated_at = now()`,
      [dockId, emergencyStopped],
    ),
  );
}

async function setTenantDock(
  tenantId: string,
  dockId: string,
  flags: { approved: boolean; enabled: boolean },
): Promise<void> {
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (tenant_id, dock_id)
       DO UPDATE SET approved = EXCLUDED.approved, enabled = EXCLUDED.enabled, updated_at = now()`,
      [tenantId, dockId, flags.approved, flags.enabled],
    ),
  );
}

beforeAll(async () => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe A', 'active'), ($2, 'Cafe B', 'active')`,
      [TENANT_A, TENANT_B],
    ),
  );
});

afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

describe('hello dock database and isolation', () => {
  // Row rules and two-restaurant checks run for every dock in tools/dock-matrix-test.
  test('matches its Drizzle schema and refuses deletes', async () => {
    expect(
      await withClient(cluster.url('postgres', 'data'), (c) => schemaDrift(c, [dkHelloNotes])),
    ).toEqual([]);

    // Confirm flicker_app cannot DELETE from dk_hello_notes (paired with valid SELECT).
    await withClient(cluster.url('flicker_app', 'data'), async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [TENANT_A]);
        await c.query(`SELECT count(*) FROM dk_hello_notes`);
        await c.query('SAVEPOINT attempt_delete');
        await expect(c.query(`DELETE FROM dk_hello_notes`)).rejects.toMatchObject({
          code: '42501',
        });
        await c.query('ROLLBACK TO SAVEPOINT attempt_delete');
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});

describe('hello dock matrix and routes', () => {
  test('passes the full dock lifecycle matrix', async () => {
    const problems = await runDockMatrix({
      dock: helloDock,
      controlDb,
      dataDb,
      tenantId: TENANT_A,
      setDockControl,
      setTenantDock,
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/hello/notes', {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/json',
            'x-record-id': id,
          },
          body: JSON.stringify({ id, title: 'Check inventory' }),
        }),
      probeRead: (app) => app.request('/api/docks/hello/notes'),
      probeSearch: (app, origin, id) =>
        app.request('/api/docks/hello/notes/search', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': id },
          body: JSON.stringify({ text: 'inventory' }),
        }),
      readContains: async (res, id) => {
        const body = (await res.json()) as { notes: readonly { id: string }[] };
        return body.notes.some((n) => n.id === id);
      },
    });
    expect(problems).toEqual([]);
  });

  test('clean disable with no open items, idempotent replay, close, and API tenant isolation', async () => {
    await setDockControl('hello', false);
    await setTenantDock(TENANT_B, 'hello', { approved: true, enabled: true });
    await setTenantDock(TENANT_A, 'hello', { approved: true, enabled: true });

    const makeApp = (tenantId: string) => {
      const app = createStationApp({
        allowedOrigins: [ORIGIN],
        logger: createLogger({ write: () => undefined }),
      });
      mountDocks(app, [helloDock], {
        controlDb,
        dataDb,
        resolveSession: async () => ({ tenantId }),
      });
      return app;
    };

    const appB = makeApp(TENANT_B);
    const appA = makeApp(TENANT_A);

    // No open items yet for Tenant B -> disable succeeds immediately without confirm.
    const cleanDisable = await appB.request('/api/docks/hello/disable', {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-record-id': randomUUID(),
      },
    });
    expect(cleanDisable.status).toBe(200);
    expect(cleanDisable.headers.get('x-dock-state')).toBe('off');
    expect(await cleanDisable.json()).toEqual({
      disabled: true,
      affectedDocks: [],
      openItems: [],
      openItemsTotal: 0,
      newlyOpenedItems: [],
    });

    // Re-enable for Tenant B.
    const reenable = await appB.request('/api/docks/hello/enable', {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-record-id': randomUUID(),
      },
    });
    expect(reenable.status).toBe(200);

    // Create note idempotently for Tenant B.
    const noteId = randomUUID();
    const createHeaders = {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-record-id': noteId,
    };
    const created = await appB.request('/api/docks/hello/notes', {
      method: 'POST',
      headers: createHeaders,
      body: JSON.stringify({ id: noteId, title: 'Morning prep' }),
    });
    expect(created.status).toBe(201);

    const replayed = await appB.request('/api/docks/hello/notes', {
      method: 'POST',
      headers: createHeaders,
      body: JSON.stringify({ id: noteId, title: 'Different title' }),
    });
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('x-idempotent-replay')).toBe('true');
    expect(await replayed.json()).toEqual({
      note: { id: noteId, title: 'Morning prep', status: 'open' },
    });

    // Tenant A cannot read or close Tenant B's note.
    const listA = (await (await appA.request('/api/docks/hello/notes')).json()) as {
      notes: readonly { id: string }[];
    };
    expect(listA.notes.some((n) => n.id === noteId)).toBe(false);

    const crossClose = await appA.request(`/api/docks/hello/notes/${noteId}/close`, {
      method: 'PATCH',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(crossClose.status).toBe(404);

    // Tenant B closes the note -> second close leaves updated_at unchanged.
    const closed = await appB.request(`/api/docks/hello/notes/${noteId}/close`, {
      method: 'PATCH',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({
      note: { id: noteId, title: 'Morning prep', status: 'closed' },
    });

    const firstClosedAt = await withClient(cluster.url('postgres', 'data'), async (c) => {
      const { rows } = await c.query<{ updated_at: Date }>(
        `SELECT updated_at FROM dk_hello_notes WHERE tenant_id = $1 AND id = $2`,
        [TENANT_B, noteId],
      );
      return rows[0]?.updated_at.toISOString();
    });
    await new Promise((r) => setTimeout(r, 15));
    const closedAgain = await appB.request(`/api/docks/hello/notes/${noteId}/close`, {
      method: 'PATCH',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(closedAgain.status).toBe(200);
    const secondClosedAt = await withClient(cluster.url('postgres', 'data'), async (c) => {
      const { rows } = await c.query<{ updated_at: Date }>(
        `SELECT updated_at FROM dk_hello_notes WHERE tenant_id = $1 AND id = $2`,
        [TENANT_B, noteId],
      );
      return rows[0]?.updated_at.toISOString();
    });
    expect(secondClosedAt).toBe(firstClosedAt);

    const afterCloseDisable = await appB.request('/api/docks/hello/disable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(afterCloseDisable.status).toBe(200);
    expect(await afterCloseDisable.json()).toEqual({
      disabled: true,
      affectedDocks: [],
      openItems: [],
      openItemsTotal: 0,
      newlyOpenedItems: [],
    });
  });

  test('pages reach every note once, search works when off, and every open note is counted', async () => {
    const tenantId = randomUUID();
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe C', 'active')`, [tenantId]),
    );
    await setDockControl('hello', false);
    await setTenantDock(tenantId, 'hello', { approved: true, enabled: true });
    // Three notes share each moment and the moments are a microsecond apart, finer than a
    // JavaScript date can hold.
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `INSERT INTO dk_hello_notes (tenant_id, id, title, status, created_at)
         SELECT $1, gen_random_uuid(), CASE WHEN n % 10 = 0 THEN '100% Rice ' ELSE 'Oil ' END || n,
                CASE WHEN n <= 205 THEN 'open' ELSE 'closed' END,
                timestamptz '2026-01-01' + (n / 3) * interval '1 microsecond'
           FROM generate_series(1, 230) n`,
        [tenantId],
      ),
    );
    // Another restaurant's notes must not be counted.
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `INSERT INTO dk_hello_notes (tenant_id, id, title)
         VALUES ($1, gen_random_uuid(), '100% Rice')`,
        [TENANT_A],
      ),
    );
    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [helloDock], { controlDb, dataDb, resolveSession: async () => ({ tenantId }) });
    interface Notes {
      notes: { id: string; title: string }[];
      total: number;
      next: string | null;
    }
    const post = (path: string, body: object) =>
      app.request(`/api/docks/hello${path}`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'x-record-id': randomUUID(),
        },
        body: JSON.stringify(body),
      });
    const readAll = async (load: (after: string | null) => Response | Promise<Response>) => {
      const pages: Notes[] = [];
      let after: string | null = null;
      do {
        const res = await load(after);
        expect(res.status).toBe(200);
        const page = (await res.json()) as Notes;
        pages.push(page);
        after = page.next;
      } while (after !== null && pages.length < 20);
      return pages;
    };

    const pages = await readAll((after) =>
      app.request(`/api/docks/hello/notes${after ? `?after=${after}` : ''}`),
    );
    expect(pages.map((p) => p.notes.length)).toEqual([50, 50, 50, 50, 30]);
    expect(pages.every((p) => p.total === 230)).toBe(true);
    expect(new Set(pages.flatMap((p) => p.notes.map((n) => n.id))).size).toBe(230);

    for (const query of ['limit=0', 'limit=201', 'after=x', 'page=2']) {
      expect((await app.request(`/api/docks/hello/notes?${query}`)).status).toBe(400);
    }
    expect((await app.request(`/api/docks/hello/notes?after=${randomUUID()}`)).status).toBe(404);

    // All 205 open notes are counted, though only the newest are listed.
    const refused = await post('/disable', {});
    expect(refused.status).toBe(409);
    const open = (await refused.json()) as { openItems: unknown[]; openItemsTotal: number };
    expect([open.openItems.length, open.openItemsTotal]).toEqual([50, 205]);
    expect((await post('/disable', { confirm: true })).status).toBe(200);

    // Off: searching still works, `%` is an ordinary character, and new notes are refused.
    const found = await readAll((after) =>
      post('/notes/search', { text: '100% rice', limit: 10, ...(after ? { after } : {}) }),
    );
    expect(found.map((p) => [p.notes.length, p.total])).toEqual([
      [10, 23],
      [10, 23],
      [3, 23],
    ]);
    const id = randomUUID();
    expect((await post('/notes', { id, title: 'Too late' })).status).toBe(403);
  });
});
