import { createHmac, randomUUID } from 'node:crypto';
import type { Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  answerCalls,
  defineDock,
  lockSittings,
  type DinerRouteDeps,
  type DockDefinition,
  type DockManifest,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import type { DockCallSet } from '@flicker/schemas';
import { createLogger, type StationEnv } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { defineEventConsumer, sendEvent } from '@flicker/station/events';
import { defineSyncKind, SyncHold } from '@flicker/station/offline/server';
import { codesForPlaces } from '@flicker/station/public';
import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { startApi, type RunningApi } from './start';

/**
 * Two made-up docks on the running server. Notes writes a note and asks Keep to file it. Neither
 * imports the other: they share the contract, as real docks share the ones in `@flicker/schemas`.
 */
const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const PIN = '4826';

const answerOf = <V extends z.ZodType>(value: V) =>
  z.union([
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({
      ok: z.literal(false),
      refusal: z.strictObject({
        reason: z.enum(['not_available', 'not_allowed', 'id_used', 'full']),
      }),
    }),
  ]);
const keepCalls = {
  file: {
    changes: true,
    whenOff: 'refuses',
    callers: ['staff', 'diner', 'event'],
    input: z.strictObject({ changeId: z.uuid(), noteId: z.uuid(), full: z.boolean() }),
    answer: answerOf(z.strictObject({ by: z.string() })),
  },
  list: {
    changes: false,
    whenOff: 'answers',
    callers: ['staff'],
    input: z.strictObject({}),
    answer: answerOf(z.array(z.uuid())),
  },
} as const satisfies DockCallSet;

const common: Omit<DockManifest, 'id' | 'number' | 'name' | 'tables' | 'events'> = {
  screens: [],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  settings: {},
  setupQuestions: [],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
};
const notesManifest = {
  ...common,
  id: 'test-notes',
  number: 901,
  name: 'Test Notes',
  tables: ['dk_test_notes_notes'],
  usesDocks: ['test-keep'],
  events: { sends: ['test-notes.note.made'], consumes: ['test-notes.note.made'] },
} as const satisfies DockManifest;
const keepManifest = {
  ...common,
  id: 'test-keep',
  number: 902,
  name: 'Test Keep',
  tables: ['dk_test_keep_files'],
  events: { sends: [], consumes: [] },
} as const satisfies DockManifest;

const noteBody = z.strictObject({
  id: z.uuid(),
  full: z.boolean().default(false),
  /** What Notes does when Keep refuses, or after it agreed. */
  then: z.enum(['go_on', 'stop']).default('go_on'),
  later: z.boolean().default(false),
  /** Notes forgets to wait for Keep. */
  forget: z.boolean().default(false),
});

const makeNote = (deps: DockRouteDeps | DinerRouteDeps) => async (c: Context<StationEnv>) => {
  const session = deps.getSession(c);
  const note = noteBody.parse(await c.req.json());
  const answer = await deps.dataDb.withTenant(session, async (tx) => {
    await tx.execute(
      sql`INSERT INTO dk_test_notes_notes (tenant_id, id) VALUES (${session.tenantId}, ${note.id})
          ON CONFLICT DO NOTHING`,
    );
    if (note.later) {
      await sendEvent(tx, session, notesManifest, {
        type: 'test-notes.note.made',
        recordId: note.id,
        changeId: note.id,
      });
      return 'later';
    }
    const keep = deps.callDock(c, 'test-keep', keepCalls, tx);
    if (note.forget) {
      void keep.file({ changeId: note.id, noteId: note.id, full: false });
      return 'forgot';
    }
    const filed = await keep.file({ changeId: note.id, noteId: note.id, full: note.full });
    if (note.then === 'stop') throw new Error('Notes gives up');
    return filed;
  });
  return c.json({ answer });
};

const notesDock: DockDefinition = defineDock({
  manifest: notesManifest,
  registerRoutes(app, deps) {
    notesDb = deps.dataDb;
    app.get('/notes', async (c) => {
      const { rows } = await deps.dataDb.withTenant(deps.getSession(c), (tx) =>
        tx.execute<{ id: string }>(sql`SELECT id FROM dk_test_notes_notes ORDER BY id`),
      );
      // Outside a transaction, so without a tx.
      const filed = await deps.callDock(c, 'test-keep', keepCalls).list({});
      return c.json({ notes: rows.map((r) => r.id), filed });
    });
    app.post('/notes', makeNote(deps));
    app.post('/code', async (c) =>
      c.json(
        await deps.dataDb.withTenant(deps.getSession(c), async (tx) => {
          const [code] = await codesForPlaces(tx, deps.getSession(c), [randomUUID()]);
          return { code: code?.code };
        }),
      ),
    );
  },
  registerDinerRoutes(app, deps) {
    app.post('/notes', makeNote(deps));
    app.get('/filed', async (c) =>
      c.json({ filed: await deps.callDock(c, 'test-keep', keepCalls).list({}) }),
    );
  },
  openItems: async () => [],
});

const keepDock = defineDock({
  manifest: keepManifest,
  registerRoutes: () => undefined,
  openItems: async () => [],
  offers: answerCalls(keepCalls)({
    file: {
      staff: 'orders.take',
      async answer({ tx, session, caller }, input) {
        if (stuck.has(input.noteId)) await new Promise(() => undefined);
        // No unique note, so filing one twice would show.
        await tx.execute(
          sql`INSERT INTO dk_test_keep_files (tenant_id, id, note_id)
              VALUES (${session.tenantId}, ${randomUUID()}, ${input.noteId})`,
        );
        if (input.full) return { ok: false, refusal: { reason: 'full' } };
        const by = caller.kind === 'staff' ? caller.principal.role : caller.kind;
        return { ok: true, value: { by } };
      },
    },
    list: {
      staff: 'any_role',
      async answer({ tx }) {
        // No filter on the restaurant: the database's own row rules must hold here too.
        const { rows } = await tx.execute<{ note_id: string }>(
          sql`SELECT note_id FROM dk_test_keep_files ORDER BY note_id`,
        );
        return { ok: true, value: rows.map((r) => r.note_id) };
      },
    },
  }),
});

/** Notes that Keep never answers for. */
const stuck = new Set<string>();
/** What the next deliveries do wrong, one each. */
const slips: ('forget' | 'second_connection')[] = [];
let slipped = 0;
let notesDb: Database | undefined;

const notesEvents = defineEventConsumer(notesManifest, {
  'test-notes.note.made': async ({ session, event, callDock }) => {
    const slip = slips.shift();
    if (slip !== undefined) slipped++;
    if (slip === 'second_connection') await notesDb?.withTenant(session, async () => undefined);
    if (slip === 'forget') {
      void callDock('test-keep', keepCalls).file({
        changeId: event.id,
        noteId: event.recordId,
        full: false,
      });
      return;
    }
    const answer = await callDock('test-keep', keepCalls).file({
      changeId: event.id,
      noteId: event.recordId,
      full: false,
    });
    if (!answer.ok) throw new Error(answer.refusal.reason);
  },
});

/** A note made without internet. It asks Keep on arrival, as the route does with internet. */
const offlineNote = defineSyncKind({
  kind: 'test-notes.note.add',
  dockId: 'test-notes',
  // The kitchen may write notes, but Keep files only for who may take orders.
  permission: 'stock.mark',
  body: z.strictObject({
    full: z.boolean().default(false),
    then: z.enum(['hold', 'fail', 'forget']).default('hold'),
    sittingId: z.uuid().optional(),
  }),
  async save({ tx, session, record, accepted, callDock }, body) {
    if (body.sittingId !== undefined) await lockSittings(tx, session, [body.sittingId]);
    await tx.execute(
      sql`INSERT INTO dk_test_notes_notes (tenant_id, id) VALUES (${session.tenantId}, ${record.id})
          ON CONFLICT DO NOTHING`,
    );
    const keep = callDock('test-keep', keepCalls);
    const file = { changeId: record.id, noteId: record.id, full: body.full };
    if (body.then === 'forget') {
      void keep.file(file);
      return undefined;
    }
    const filed = await keep.file(file);
    if (body.then === 'fail') throw new Error('Notes gives up');
    // A manager may take the note without its filing, but not when Keep is only away for a while.
    if (!filed.ok && !(accepted && filed.refusal.reason === 'full')) {
      throw new SyncHold(filed.refusal.reason);
    }
    return undefined;
  },
});

const emailAdapter = createTestEmailAdapter();
let api: RunningApi;

/** Each has its own address, because sign-ins are limited by address. */
let browsers = 0;
class Browser {
  readonly jar = new Map<string, string>();
  readonly address = `198.51.100.${1 + (browsers++ % 250)}`;
  async send(method: string, path: string, body?: { id?: string } & Record<string, unknown>) {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        'cf-connecting-ip': this.address,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(method !== 'GET' ? { 'x-record-id': body?.id ?? randomUUID() } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  async ok(method: string, path: string, body?: { id?: string } & Record<string, unknown>) {
    const res = await this.send(method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async note(more: Record<string, unknown> = {}, path = 'docks/test-notes/notes') {
    const id = (more['id'] as string | undefined) ?? randomUUID();
    const { status, body } = await this.send('POST', path, { id, ...more });
    return { id, status, answer: body['answer'] };
  }
  async lists() {
    return (await this.ok('GET', 'docks/test-notes/notes')) as { notes: string[]; filed: unknown };
  }
}

const superuser = (name: 'control' | 'data', text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', name), (c) => c.query(text, values));

async function setKeep(approved: boolean, enabled: boolean, stopped = false): Promise<void> {
  await superuser(
    'control',
    `UPDATE tenant_docks SET approved = $1, enabled = $2 WHERE dock_id = 'test-keep'`,
    [approved, enabled],
  );
  await superuser(
    'control',
    `UPDATE dock_controls SET emergency_stopped = $1 WHERE dock_id = 'test-keep'`,
    [stopped],
  );
}

async function signIn(email: string, tenantId: string): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', 'auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', 'auth/email-otp/verify', { email, otp });
  await browser.ok('POST', 'auth/select-tenant', { tenantId });
  return browser;
}

/** A new restaurant with both docks, and its owner signed in by email. */
async function restaurant() {
  const [tenantId, userId, outletId] = [randomUUID(), randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await superuser(
    'control',
    `WITH t AS (INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')),
          u AS (INSERT INTO auth_users (id, email, email_verified, name) VALUES ($2, $3, true, 'O')),
          d AS (INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
                VALUES ($1, 'test-notes', true, true), ($1, 'test-keep', true, true))
     SELECT 1`,
    [tenantId, userId, email],
  );
  await superuser('control', `INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
    tenantId,
    userId,
  ]);
  await superuser('data', `INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
    tenantId,
    outletId,
  ]);
  return { tenantId, outletId, email, owner: await signIn(email, tenantId) };
}

beforeAll(async () => {
  await withClient(cluster.url('flicker_owner', 'data'), (c) =>
    c.query(`
      CREATE TABLE dk_test_notes_notes (
        tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
      SELECT app.protect('dk_test_notes_notes');
      GRANT SELECT, INSERT ON dk_test_notes_notes TO flicker_app;
      CREATE TABLE dk_test_keep_files (
        tenant_id uuid NOT NULL, id uuid NOT NULL, note_id uuid NOT NULL,
        PRIMARY KEY (tenant_id, id));
      SELECT app.protect('dk_test_keep_files');
      GRANT SELECT, INSERT ON dk_test_keep_files TO flicker_app;`),
  );
  await superuser('control', `INSERT INTO dock_controls (dock_id) VALUES ('test-keep')`);
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter,
    logger: createLogger({ write: () => undefined }),
    port: 0,
    docks: [notesDock, keepDock],
    eventConsumers: [notesEvents],
    syncKinds: [offlineNote],
    eventTiming: { sweepMs: 50, retryDelayMs: () => 50, handlerTimeoutMs: 1_000 },
  });
});
afterAll(() => api.stop());
beforeEach(() => setKeep(true, true));

const yes = (value: unknown) => ({ ok: true, value });
const no = (reason: string) => ({ ok: false, refusal: { reason } });

describe('calls between docks on the running server', () => {
  test('both on: the note and its filing are saved, once, also when sent again', async () => {
    const { owner } = await restaurant();
    const { id, answer } = await owner.note();
    expect(answer).toEqual(yes({ by: 'owner' }));
    expect((await owner.note({ id })).answer).toEqual(answer);
    expect(await owner.lists()).toEqual({ notes: [id], filed: yes([id]) });
  });

  test('a refusal leaves the choice to the asking dock', async () => {
    const { owner } = await restaurant();
    const kept = await owner.note({ full: true });
    expect(kept.answer).toEqual(no('full'));
    expect((await owner.note({ full: true, then: 'stop' })).status).toBe(500);
    expect(await owner.lists()).toEqual({ notes: [kept.id], filed: yes([]) });
  });

  test('if the asking dock fails afterwards, nothing is saved in either', async () => {
    const { owner } = await restaurant();
    expect((await owner.note({ then: 'stop' })).status).toBe(500);
    expect(await owner.lists()).toEqual({ notes: [], filed: yes([]) });
  });

  test.each([
    ['off', () => setKeep(true, false), true],
    ['stopped', () => setKeep(true, true, true), true],
    ['not approved', () => setKeep(false, true), false],
  ])('%s: the note is saved, and the answer is "not available"', async (_, turn, lookups) => {
    const { owner } = await restaurant();
    const old = await owner.note();
    await turn();
    const { id, status, answer } = await owner.note();
    expect(status).toBe(200);
    expect(answer).toEqual(no('not_available'));
    expect(await owner.lists()).toEqual({
      notes: [old.id, id].sort(),
      filed: lookups ? yes([old.id]) : no('not_available'),
    });
  });

  test('a repeat of what was saved gets its answer, though the dock is off since', async () => {
    const { owner } = await restaurant();
    const { id, answer } = await owner.note();
    for (const turn of [() => setKeep(true, false), () => setKeep(false, true)]) {
      await turn();
      expect((await owner.note({ id })).answer).toEqual(answer);
      expect((await owner.note()).answer).toEqual(no('not_available'));
    }
    await setKeep(true, true);
    expect((await owner.lists()).filed).toEqual(yes([id]));
  });

  test('a call that the dock did not wait for saves nothing, and can be sent again', async () => {
    const { owner } = await restaurant();
    const { id, status } = await owner.note({ forget: true });
    expect(status).toBe(500);
    expect(await owner.lists()).toEqual({ notes: [], filed: yes([]) });
    expect((await owner.note({ id })).answer).toEqual(yes({ by: 'owner' }));
  });

  test('an event handler that forgets to wait, or opens a second transaction, is tried again', async () => {
    const { owner } = await restaurant();
    slips.push('forget', 'second_connection');
    const { id } = await owner.note({ later: true });
    await vi.waitFor(async () => expect((await owner.lists()).filed).toEqual(yes([id])), {
      timeout: 5_000,
    });
    expect(slipped).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await owner.lists()).filed).toEqual(yes([id]));
  });

  test.each([['awaited'], ['forgotten']])(
    'a call that never ends, %s, does not hold up another restaurant',
    async (how) => {
      const [a, b] = [await restaurant(), await restaurant()];
      const id = randomUUID();
      stuck.add(id);
      const before = slipped;
      if (how === 'forgotten') slips.push('forget');
      await a.owner.note({ id, later: true });
      if (how === 'forgotten') await vi.waitFor(() => expect(slipped).toBe(before + 1));
      const theirs = await b.owner.note({ later: true });
      await vi.waitFor(
        async () => expect((await b.owner.lists()).filed).toEqual(yes([theirs.id])),
        { timeout: 4_000 },
      );
      expect((await a.owner.lists()).filed).toEqual(yes([]));
      stuck.delete(id);
      await vi.waitFor(async () => expect((await a.owner.lists()).filed).toEqual(yes([id])), {
        timeout: 4_000,
      });
    },
    15_000,
  );

  test('two restaurants stay apart, with the same ids and at the same moment', async () => {
    const [a, b] = [await restaurant(), await restaurant()];
    const id = randomUUID();
    const onlyA = await a.owner.note();
    await Promise.all([a, b, a, b, a, b].map(({ owner }) => owner.note({ id })));
    const both = [onlyA.id, id].sort();
    expect(await a.owner.lists()).toEqual({ notes: both, filed: yes(both) });
    expect(await b.owner.lists()).toEqual({ notes: [id], filed: yes([id]) });
  });

  test('more requests at once than there are connections all finish', async () => {
    const { owner } = await restaurant();
    const sent = await Promise.all(Array.from({ length: 25 }, () => owner.note()));
    expect(sent.map((s) => s.status)).toEqual(sent.map(() => 200));
    const all = sent.map((s) => s.id).sort();
    expect(await owner.lists()).toEqual({ notes: all, filed: yes(all) });
  });

  test('the role of the person asking is checked by the other dock', async () => {
    const { owner, email, tenantId, outletId } = await restaurant();
    const staff = { owner: randomUUID(), waiter: randomUUID(), kitchen: randomUUID() };
    for (const [role, id] of Object.entries(staff)) {
      await owner.ok('POST', 'staff', { id, name: role, role, pin: PIN });
    }
    const till = await signIn(email, tenantId);
    await till.ok('POST', 'devices', { id: randomUUID(), name: 'Till', outletId });
    await till.ok('POST', 'staff-session', { staffId: staff.kitchen, pin: PIN });
    expect((await till.note()).answer).toEqual(no('not_allowed'));
    await till.ok('POST', 'staff-session', { staffId: staff.waiter, pin: PIN });
    expect((await till.note()).answer).toEqual(yes({ by: 'waiter' }));
  });

  test('a diner asks as a diner, also on a browser where staff are signed in', async () => {
    const { owner } = await restaurant();
    const { code } = await owner.ok('POST', 'docks/test-notes/code');
    const { visitId } = await owner.ok('POST', 'visits', { code });
    const path = `visits/${String(visitId)}/docks/test-notes`;
    const { id, answer } = await owner.note({}, `${path}/notes`);
    expect(answer).toEqual(yes({ by: 'diner' }));
    expect(await owner.ok('GET', `${path}/filed`)).toEqual({ filed: no('not_allowed') });
    expect(await owner.lists()).toEqual({ notes: [id], filed: yes([id]) });
  });

  test('an event handler asks for the restaurant, and is tried again until the dock is on', async () => {
    const { owner } = await restaurant();
    await setKeep(true, false);
    const { id } = await owner.note({ later: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await owner.lists()).toEqual({ notes: [id], filed: yes([]) });
    await setKeep(true, true);
    await vi.waitFor(async () => expect((await owner.lists()).filed).toEqual(yes([id])), {
      timeout: 5_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await owner.lists()).filed).toEqual(yes([id]));
  });
});

interface Made {
  id: string;
  kind: string;
  madeAt: string;
  pass: string;
  body: string;
}

/** A restaurant with one shared device for each role, each with someone's PIN entered on it. */
async function withTills<R extends string>(...roles: R[]) {
  const place = await restaurant();
  const { owner, email, tenantId, outletId } = place;
  const till = async (role: R) => {
    const staffId = randomUUID();
    await owner.ok('POST', 'staff', { id: staffId, name: `The ${role}`, role, pin: PIN });
    const browser = await signIn(email, tenantId);
    const deviceId = randomUUID();
    await browser.ok('POST', 'devices', { id: deviceId, name: `Till ${role}`, outletId });
    await browser.ok('POST', 'staff-session', { staffId, pin: PIN });
    const { pass } = await browser.ok('POST', 'offline/start');
    /** What this device saves while there is no internet. */
    const make = (body: object = {}, id: string = randomUUID()): Made => ({
      id,
      kind: 'test-notes.note.add',
      madeAt: new Date().toISOString(),
      pass: String(pass),
      body: JSON.stringify(body),
    });
    const send = async (...records: Made[]) =>
      (await browser.ok('POST', 'sync', { tenantId, records }))['results'];
    const decide = (id: string, decision: string) =>
      browser.ok('POST', `sync/records/${id}/decide`, { decision });
    return { browser, staffId, deviceId, make, send, decide };
  };
  // No shared device without an owner who has a PIN.
  await owner.ok('POST', 'staff', { id: randomUUID(), name: 'O', role: 'owner', pin: PIN });
  const tills = {} as Record<R, Awaited<ReturnType<typeof till>>>;
  for (const role of roles) tills[role] = await till(role);
  return { ...place, tills };
}

/** The record as another device has it after scanning a QR code: a proof in place of the pass. */
function byQr(record: Made): Made {
  const [, claims = '', signature = ''] = record.pass.split('.');
  const text = JSON.stringify([record.id, record.kind, record.madeAt, record.body]);
  const proof = createHmac('sha256', signature).update(text).digest('base64url');
  return { ...record, pass: `r1.${claims}.${proof}` };
}

const saved = (id: string) => ({ id, status: 'saved' });
const held = (id: string, reason: string) => ({ id, status: 'held', reason });

describe('calls from records made without internet, on the running server', () => {
  test('both on: the note and its filing are saved, for the person who made it', async () => {
    const { owner, tills } = await withTills('waiter');
    const { waiter } = tills;
    const note = waiter.make();
    expect(await waiter.send(note)).toEqual([saved(note.id)]);
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });
    // With internet the same note gets the first answer: the base knows it as the same change.
    expect((await waiter.browser.note({ id: note.id })).answer).toEqual(yes({ by: 'waiter' }));
    expect((await owner.lists()).filed).toEqual(yes([note.id]));
  });

  test('by internet and by QR, at the same moment and again: one effect in both docks', async () => {
    const { owner, tills } = await withTills('waiter', 'manager');
    const { waiter, manager } = tills;
    const note = waiter.make();
    const both = () =>
      Promise.all([waiter.send(note), manager.send(byQr(note)), waiter.send(note)]);
    const once = [saved(note.id)];
    expect(await both()).toEqual([once, once, once]);
    expect(await both()).toEqual([once, once, once]);
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });

    // Made with the rights of who made it, not of the manager whose device brought it.
    const { tills: more, owner: other } = await withTills('kitchen', 'manager');
    const theirs = more.kitchen.make();
    expect(await more.manager.send(byQr(theirs))).toEqual([held(theirs.id, 'not_allowed')]);
    expect(await other.lists()).toEqual({ notes: [], filed: yes([]) });
  });

  test('a record brought by a device of another outlet asks as usual, and stays with its own', async () => {
    const { tenantId, owner, tills } = await withTills('waiter', 'manager');
    const second = randomUUID();
    await superuser('data', `INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Lake')`, [
      ...[tenantId, second],
    ]);
    await superuser('data', `UPDATE devices SET outlet_id = $2 WHERE tenant_id = $1 AND id = $3`, [
      ...[tenantId, second, tills.waiter.deviceId],
    ]);
    const note = tills.waiter.make();
    expect(await tills.manager.send(byQr(note))).toEqual([saved(note.id)]);
    expect(await tills.waiter.send(note)).toEqual([saved(note.id)]);
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });
    const { rows } = await superuser(
      'data',
      `SELECT outlet_id FROM sync_records WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(rows).toEqual([{ outlet_id: second }]);
  });

  test.each([
    ['off', () => setKeep(true, false)],
    ['stopped', () => setKeep(true, true, true)],
    ['not approved', () => setKeep(false, true)],
  ])('%s: the record is held, and a manager can save it once Keep is back', async (_, turn) => {
    const { owner, tills } = await withTills('waiter', 'manager');
    const { waiter, manager } = tills;
    const note = waiter.make();
    await turn();
    const kept = held(note.id, 'not_available');
    expect(await waiter.send(note)).toEqual([kept]);
    expect(await waiter.send(note)).toEqual([kept]);
    expect(await manager.decide(note.id, 'accept')).toEqual(kept);
    expect((await owner.lists()).notes).toEqual([]);
    expect(await manager.browser.ok('GET', 'sync/records')).toMatchObject({
      records: [{ ...kept, staffId: waiter.staffId, body: note.body }],
    });

    await setKeep(true, true);
    expect(await manager.decide(note.id, 'accept')).toEqual(saved(note.id));
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });
  });

  test('a refusal keeps the record and nothing else, and the next record goes on', async () => {
    const { owner, tills } = await withTills('waiter', 'manager');
    const { waiter, manager } = tills;
    const [full, next] = [waiter.make({ full: true }), waiter.make()];
    expect(await waiter.send(full, next)).toEqual([held(full.id, 'full'), saved(next.id)]);
    expect(await owner.lists()).toEqual({ notes: [next.id], filed: yes([next.id]) });
    expect(await manager.decide(full.id, 'accept')).toEqual(saved(full.id));
    expect(await owner.lists()).toEqual({
      notes: [full.id, next.id].sort(),
      filed: yes([next.id]),
    });
  });

  test.each([['fail'], ['forget']])(
    'if the asking dock goes wrong (%s), neither dock saves and the record is held',
    async (then) => {
      const { owner, tills } = await withTills('waiter');
      const note = tills.waiter.make({ then });
      expect(await tills.waiter.send(note)).toEqual([held(note.id, 'failed')]);
      expect(await owner.lists()).toEqual({ notes: [], filed: yes([]) });
    },
  );

  test('Keep checks the right of the maker, and of the manager who accepts it', async () => {
    const { owner, tills } = await withTills('kitchen', 'manager');
    const { kitchen, manager } = tills;
    const note = kitchen.make();
    expect(await kitchen.send(note)).toEqual([held(note.id, 'not_allowed')]);
    expect(await manager.decide(note.id, 'accept')).toEqual(saved(note.id));
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });
    // Keep was still told who made it.
    const answers = await superuser(
      'data',
      `SELECT answer FROM dock_changes WHERE change_id = $1`,
      [note.id],
    );
    expect(answers.rows).toEqual([{ answer: yes({ by: 'kitchen' }) }]);
  });

  test('a sitting that someone holds makes the record wait its turn', async () => {
    const { owner, tenantId, tills } = await withTills('waiter');
    const sittingId = randomUUID();
    const note = tills.waiter.make({ sittingId });
    let done = false;
    let free = (): void => undefined;
    let hold = (): void => undefined;
    const isFree = new Promise<void>((resolve) => (free = resolve));
    const isHeld = new Promise<void>((resolve) => (hold = resolve));
    const holder = notesDb?.withTenant({ tenantId }, async (tx) => {
      await lockSittings(tx, { tenantId }, [sittingId]);
      hold();
      await isFree;
    });
    await isHeld;
    const sending = tills.waiter.send(note).finally(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    expect((await owner.lists()).notes).toEqual([]);
    free();
    await holder;
    expect(await sending).toEqual([saved(note.id)]);
    expect((await owner.lists()).filed).toEqual(yes([note.id]));
  });

  test('accepting a held record from a deactivated owner uses the manager role, not owner', async () => {
    const { owner, tills } = await withTills('owner', 'manager');
    const { owner: formerOwner, manager } = tills;
    const note = formerOwner.make();
    await superuser('data', `UPDATE staff SET active = false WHERE id = $1`, [formerOwner.staffId]);
    expect(await formerOwner.send(note)).toEqual([held(note.id, 'person_left')]);
    expect(await manager.decide(note.id, 'accept')).toEqual(saved(note.id));
    expect(await owner.lists()).toEqual({ notes: [note.id], filed: yes([note.id]) });
    const answers = await superuser(
      'data',
      `SELECT answer FROM dock_changes WHERE change_id = $1`,
      [note.id],
    );
    expect(answers.rows).toEqual([{ answer: yes({ by: 'manager' }) }]);
  });

  test('nor does an owner whose PIN was changed, however often a manager tries', async () => {
    const { owner, tills } = await withTills('owner', 'manager');
    const note = tills.owner.make();
    await superuser('data', `UPDATE staff SET pin_hash = pin_hash || 'x' WHERE id = $1`, [
      tills.owner.staffId,
    ]);
    expect(await tills.owner.send(note)).toEqual([held(note.id, 'pin_changed')]);
    // Held again for another reason: that must not make it the owner's.
    await setKeep(true, false);
    expect(await tills.manager.decide(note.id, 'accept')).toEqual(held(note.id, 'not_available'));
    await setKeep(true, true);
    expect(await tills.manager.decide(note.id, 'accept')).toEqual(saved(note.id));
    expect((await owner.lists()).filed).toEqual(yes([note.id]));
    const answers = await superuser(
      'data',
      `SELECT answer FROM dock_changes WHERE change_id = $1`,
      [note.id],
    );
    expect(answers.rows).toEqual([{ answer: yes({ by: 'manager' }) }]);
  });

  test('two restaurants stay apart, with the same ids and at the same moment', async () => {
    const [a, b] = [await withTills('waiter'), await withTills('waiter')];
    const id = randomUUID();
    const [ofA, ofB] = [a.tills.waiter.make({}, id), b.tills.waiter.make({}, id)];
    expect(await Promise.all([a.tills.waiter.send(ofA), b.tills.waiter.send(ofB)])).toEqual([
      [saved(id)],
      [saved(id)],
    ]);
    const onlyA = a.tills.waiter.make();
    // One restaurant's record on the other's device is not taken, and asks nobody.
    expect(await b.tills.waiter.send(byQr(onlyA))).toEqual([{ id: onlyA.id, status: 'refused' }]);
    expect(await a.tills.waiter.send(onlyA)).toEqual([saved(onlyA.id)]);
    const both = [id, onlyA.id].sort();
    expect(await a.owner.lists()).toEqual({ notes: both, filed: yes(both) });
    expect(await b.owner.lists()).toEqual({ notes: [id], filed: yes([id]) });
  });
});
