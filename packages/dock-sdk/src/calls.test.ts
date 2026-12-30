import { randomUUID } from 'node:crypto';
import { data, openDatabase, type Database, type Tx } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { menuCalls, type DockCall, type DockCallSet } from '@flicker/schemas';
import { fakeMenu } from '@flicker/schemas/testing';
import type { Principal, StaffRole } from '@flicker/station/staff';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  answerCalls,
  createDockCalls,
  CHANGES_KEPT_DAYS,
  oneTransactionAtATime,
  type AnswerContext,
  type CallerIdentity,
  type DockOffer,
} from './calls';
import { defineDock, type DockDefinition, type DockState } from './manifest';
import { lockSittings } from './sittings';
import { standInDock } from './testing';

const cluster = testDatabases();
/** One connection: a call that took a second one inside a transaction would wait until it fails. */
let single: Database;
let db: Database;
/** Not guarded, for a second connection while a transaction of `db` is open. */
let other: Database;
beforeAll(() => {
  single = oneTransactionAtATime(openDatabase(cluster.url('flicker_app', 'data'), { max: 1 }));
  other = openDatabase(cluster.url('flicker_app', 'data'));
  db = oneTransactionAtATime(openDatabase(cluster.url('flicker_app', 'data')));
});
afterAll(() => Promise.all([single.close(), db.close(), other.close()]));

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
const everyone = ['staff', 'diner', 'event'] as const;
const addInput = z.strictObject({ changeId: z.uuid(), name: z.string() });
const added = z.strictObject({ id: z.uuid() });

const keepCalls = {
  add: {
    changes: true,
    whenOff: 'refuses',
    callers: everyone,
    input: addInput,
    answer: answerOf(added),
  },
  end: {
    changes: true,
    whenOff: 'refuses',
    finishes: true,
    callers: everyone,
    input: addInput,
    answer: answerOf(added),
  },
  managersOnly: {
    changes: true,
    whenOff: 'refuses',
    callers: ['staff'],
    input: addInput,
    answer: answerOf(added),
  },
  list: {
    changes: false,
    whenOff: 'answers',
    callers: everyone,
    input: z.strictObject({}),
    answer: answerOf(z.array(z.string())),
  },
  listNew: {
    changes: false,
    whenOff: 'refuses',
    callers: everyone,
    input: z.strictObject({}),
    answer: answerOf(z.array(z.string())),
  },
  careless: {
    changes: false,
    whenOff: 'answers',
    callers: everyone,
    input: z.strictObject({ do: z.enum(['write', 'wrong_answer', 'call_back', 'third']) }),
    answer: answerOf(z.array(z.string())),
  },
} as const satisfies DockCallSet;
const thirdCalls = { add: keepCalls.add } as const satisfies DockCallSet;

/** Outlets stand in for a dock's own table. */
async function insert(tx: Tx, tenantId: string, name: string): Promise<string> {
  const id = randomUUID();
  await tx.insert(data.outlets).values({ tenantId, id, name });
  return id;
}
/** Writes first and refuses after, as a dock that finds a problem late. */
async function add({ tx, session, callDock }: AnswerContext, input: z.infer<typeof addInput>) {
  const id = await insert(tx, session.tenantId, input.name);
  if (input.name === 'forgetful') {
    void callDock('third', thirdCalls).add({ changeId: randomUUID(), name: 'third' });
  }
  if (input.name === 'gives up') {
    void callDock('third', thirdCalls).add({ changeId: randomUUID(), name: 'third' });
    throw new Error('gave up');
  }
  if (input.name === 'broken') await tx.execute('SELECT 1 / 0');
  if (input.name === 'too many') return { ok: false, refusal: { reason: 'full' } } as const;
  return { ok: true, value: { id } } as const;
}
async function list({ tx }: AnswerContext) {
  const rows = await tx.select({ name: data.outlets.name }).from(data.outlets);
  return { ok: true as const, value: rows.map((r) => r.name).sort() };
}

function dock(id: string, number: number, usesDocks: string[], offers?: DockOffer): DockDefinition {
  return defineDock({
    manifest: {
      id,
      number,
      name: id,
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: [],
      usesDocks,
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Works.', whenOff: 'Refuses changes.' },
    },
    registerRoutes: () => undefined,
    openItems: async () => [],
    ...(offers !== undefined ? { offers } : {}),
  });
}

const calls = createDockCalls([
  dock('ask', 1, ['keep', 'silent', 'gone']),
  dock(
    'keep',
    2,
    ['ask', 'third'],
    answerCalls(keepCalls)({
      add: { staff: 'any_role', answer: add },
      end: { staff: 'any_role', answer: add },
      managersOnly: { staff: 'menu.manage', answer: add },
      list: { staff: 'any_role', answer: list },
      listNew: { staff: 'any_role', answer: list },
      careless: {
        staff: 'any_role',
        async answer(context, input) {
          if (input.do === 'write') await insert(context.tx, context.session.tenantId, 'careless');
          if (input.do === 'call_back') context.callDock('ask', keepCalls);
          if (input.do === 'third') {
            await context.callDock('third', thirdCalls).add({ changeId: randomUUID(), name: 'x' });
          }
          const value: string[] = input.do === 'wrong_answer' ? [1 as never] : [];
          return { ok: true, value };
        },
      },
    }),
  ),
  dock('third', 3, [], answerCalls(thirdCalls)({ add: { staff: 'any_role', answer: add } })),
  dock('silent', 4, []),
]);

const staff = (role: StaffRole): CallerIdentity => ({
  kind: 'staff',
  principal: { kind: 'staff', role } as Principal,
});
const diner = (tenantId: string): CallerIdentity => ({
  kind: 'diner',
  visit: { tenantId, visitId: randomUUID(), placeId: randomUUID() },
});

function asking(
  tenantId: string,
  more: { caller?: CallerIdentity; state?: DockState | undefined; tx?: Tx; on?: Database } = {},
) {
  const state = 'state' in more ? more.state : 'on';
  return calls.from('ask', {
    session: { tenantId },
    states: { ask: 'on', third: 'on', silent: 'on', ...(state !== undefined && { keep: state }) },
    caller: more.caller ?? staff('waiter'),
    db: more.on ?? db,
    ...(more.tx !== undefined ? { tx: more.tx } : {}),
  });
}
const names = (tenantId: string) =>
  db.withTenant({ tenantId }, async (tx) =>
    (await tx.select({ name: data.outlets.name }).from(data.outlets)).map((r) => r.name).sort(),
  );
const change = (name: string, changeId: string = randomUUID()) => ({ changeId, name });
const no = (reason: string) => ({ ok: false, refusal: { reason } });

describe('who may ask, and when', () => {
  test('the state of the other dock decides which calls it answers', async () => {
    const t = randomUUID();
    await asking(t)('keep', keepCalls).add(change('old'));
    for (const [state, lookup, rest] of [
      ['on', true, true],
      ['off', true, false],
      ['stopped', true, false],
      ['missing_dependency', true, false],
      ['unapproved', false, false],
      [undefined, false, false],
    ] as const) {
      const keep = asking(t, { state })('keep', keepCalls);
      const old = { ok: true, value: ['old'] };
      expect(await keep.list({}), `${state}`).toEqual(lookup ? old : no('not_available'));
      expect(await keep.listNew({}), `${state}`).toEqual(rest ? old : no('not_available'));
      if (!rest) expect(await keep.add(change('new'))).toEqual(no('not_available'));
    }
    expect(await names(t)).toEqual(['old']);
  });

  test('a read-only dock finishes what is open and begins nothing', async () => {
    const t = randomUUID();
    const keep = asking(t, { state: 'read_only' })('keep', keepCalls);
    expect(await keep.add(change('new'))).toEqual(no('not_available'));
    expect(await keep.end(change('end'))).toMatchObject({ ok: true });
    expect(await keep.list({})).toEqual({ ok: true, value: ['end'] });
    expect(await asking(t, { state: 'off' })('keep', keepCalls).end(change('x'))).toEqual(
      no('not_available'),
    );
    // One that asks and is read-only itself was only let in to finish something.
    const both = calls.from('ask', {
      session: { tenantId: t },
      states: { ask: 'read_only', keep: 'read_only' },
      caller: staff('waiter'),
      db,
    })('keep', keepCalls);
    expect(await both.add(change('part of it'))).toMatchObject({ ok: true });
  });

  test('a dock that is not there, or answers nothing, is not available', async () => {
    const ask = asking(randomUUID());
    expect(await ask('gone', keepCalls).list({})).toEqual(no('not_available'));
    expect(await ask('silent', keepCalls).add(change('x'))).toEqual(no('not_available'));
  });

  test('a role without the right, a diner and an event are refused', async () => {
    const t = randomUUID();
    for (const caller of [
      staff('waiter'),
      staff('kitchen'),
      diner(t),
      { kind: 'event' } as const,
    ]) {
      const keep = asking(t, { caller })('keep', keepCalls);
      expect(await keep.managersOnly(change('x'))).toEqual(no('not_allowed'));
      expect(await keep.list({})).toEqual({ ok: true, value: [] });
    }
    const manager = asking(t, { caller: staff('manager') })('keep', keepCalls);
    expect(await manager.managersOnly(change('y'))).toMatchObject({ ok: true });
    expect(await names(t)).toEqual(['y']);
  });
});

describe('saving together', () => {
  test('both are saved, or neither, on one connection', async () => {
    const t = randomUUID();
    const work = (fail: boolean) =>
      single.withTenant({ tenantId: t }, async (tx) => {
        await insert(tx, t, 'mine');
        expect(
          await asking(t, { tx, on: single })('keep', keepCalls).add(change('theirs')),
        ).toMatchObject({ ok: true });
        if (fail) throw new Error('changed my mind');
      });
    await expect(work(true)).rejects.toThrow('changed my mind');
    expect(await names(t)).toEqual([]);
    await work(false);
    expect(await names(t)).toEqual(['mine', 'theirs']);
  });

  test('a refusal or an error undoes only what the other dock did', async () => {
    const t = randomUUID();
    await db.withTenant({ tenantId: t }, async (tx) => {
      const keep = asking(t, { tx })('keep', keepCalls);
      await insert(tx, t, 'before');
      expect(await keep.add(change('too many'))).toEqual(no('full'));
      await expect(keep.add(change('broken'))).rejects.toThrow();
      // The transaction is writable again after a lookup.
      expect(await keep.list({})).toEqual({ ok: true, value: ['before'] });
      await insert(tx, t, 'after');
    });
    expect(await names(t)).toEqual(['after', 'before']);
  });

  test('calls sent side by side in one transaction do not undo each other', async () => {
    const t = randomUUID();
    await db.withTenant({ tenantId: t }, async (tx) => {
      const keep = asking(t, { tx })('keep', keepCalls);
      const answers = await Promise.all(
        ['too many', 'a', 'too many', 'b', 'too many'].map((name) => keep.add(change(name))),
      );
      expect(answers.map((a) => a.ok)).toEqual([false, true, false, true, false]);
    });
    expect(await names(t)).toEqual(['a', 'b']);
  });

  test('a transaction inside another is refused', async () => {
    const t = randomUUID();
    const guarded = single;
    const session = { tenantId: t };
    let later: Promise<unknown> | undefined;
    await guarded.withTenant(session, async (tx) => {
      const forgotten = asking(t, { on: guarded })('keep', keepCalls);
      await expect(forgotten.list({})).rejects.toThrow('already open');
      await expect(guarded.withTenant(session, async () => 1)).rejects.toThrow('already open');
      await expect(guarded.findPublicPlace('x')).rejects.toThrow('already open');
      later = new Promise((r) => setTimeout(r, 50)).then(() =>
        guarded.withTenant(session, async () => 'fine'),
      );
      await insert(tx, t, 'kept');
    });
    // Work that merely began in there may use the database once the transaction has ended.
    expect(await later).toBe('fine');
    expect(await names(t)).toEqual(['kept']);
  });
});

describe('repeats', () => {
  test('the same change is made once and gets the first answer', async () => {
    const t = randomUUID();
    const keep = asking(t)('keep', keepCalls);
    const wanted = change('once');
    const first = await keep.add(wanted);
    expect(first.ok).toBe(true);
    // Another person and another order of keys: still the same change.
    const again = asking(t, { caller: staff('manager') })('keep', keepCalls);
    expect(await again.add({ name: wanted.name, changeId: wanted.changeId })).toEqual(first);
    expect(await names(t)).toEqual(['once']);
  });

  test('what was saved is remembered when the dock is off since, or no longer approved', async () => {
    const [t, other] = [randomUUID(), randomUUID()];
    const wanted = change('saved');
    const first = await asking(t)('keep', keepCalls).add(wanted);
    for (const state of [
      'off',
      'stopped',
      'missing_dependency',
      'unapproved',
      undefined,
    ] as const) {
      const keep = asking(t, { state })('keep', keepCalls);
      expect(await keep.add(wanted), `${state}`).toEqual(first);
      expect(await keep.add(change('new'))).toEqual(no('not_available'));
      expect(await keep.add({ ...wanted, name: 'other' })).toEqual(no('id_used'));
      const event = asking(t, { state, caller: { kind: 'event' } })('keep', keepCalls);
      expect(await event.add(wanted)).toEqual(no('id_used'));
      expect(await asking(other, { state })('keep', keepCalls).add(wanted)).toEqual(
        no('not_available'),
      );
    }
    expect(await names(t)).toEqual(['saved']);
    expect(await names(other)).toEqual([]);
  });

  test('a repeat waits for a first copy that is still being saved, though the dock is off', async () => {
    const t = randomUUID();
    const wanted = change('slow');
    const { promise: begun, resolve: saving } = Promise.withResolvers<undefined>();
    const first = db.withTenant({ tenantId: t }, async (tx) => {
      const answer = await asking(t, { tx })('keep', keepCalls).add(wanted);
      saving(undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return answer;
    });
    await begun;
    const repeat = asking(t, { state: 'off' })('keep', keepCalls).add(wanted);
    expect(await first).toMatchObject({ ok: true });
    expect(await repeat).toEqual(await first);
  });

  test('old answers are cleared away, and young ones cannot be', async () => {
    const t = randomUUID();
    const old = change('old');
    const keep = asking(t)('keep', keepCalls);
    await keep.add(old);
    await keep.add(change('young'));
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `UPDATE dock_changes SET created_at = now() - interval '${CHANGES_KEPT_DAYS + 1} days'
          WHERE change_id = $1`,
        [old.changeId],
      ),
    );
    const ids = () =>
      db.withTenant({ tenantId: t }, async (tx) =>
        (await tx.select({ id: data.dockChanges.changeId }).from(data.dockChanges)).map(
          (r) => r.id,
        ),
      );
    expect(await ids()).toHaveLength(2);
    await keep.add(change('another'));
    expect(await ids()).toHaveLength(2);
    expect(await ids()).not.toContain(old.changeId);
    await db.withTenant({ tenantId: t }, (tx) => tx.delete(data.dockChanges));
    expect(await ids()).toHaveLength(2);
  });

  test('one change clears away a few old answers, not all of them', async () => {
    const t = randomUUID();
    const keep = asking(t)('keep', keepCalls);
    for (let n = 0; n < 12; n++) await keep.add(change('old'));
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(`UPDATE dock_changes SET created_at = '2020-01-01' WHERE tenant_id = $1`, [t]),
    );
    await keep.add(change('new'));
    const left = await db.withTenant({ tenantId: t }, (tx) => tx.$count(data.dockChanges));
    expect(left).toBe(12 - 5 + 1);
  });

  test('copies sent together are one change', async () => {
    const t = randomUUID();
    const wanted = change('together');
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => asking(t)('keep', keepCalls).add(wanted)),
    );
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(await names(t)).toEqual(['together']);
  });

  test('an id used for something else in that dock is refused, elsewhere it is free', async () => {
    const [t, other] = [randomUUID(), randomUUID()];
    const wanted = change('first');
    const keep = asking(t, { caller: staff('manager') })('keep', keepCalls);
    await keep.add(wanted);
    expect(await keep.add({ ...wanted, name: 'second' })).toEqual(no('id_used'));
    expect(await keep.managersOnly(wanted)).toEqual(no('id_used'));
    expect(await asking(other)('keep', keepCalls).add(wanted)).toMatchObject({ ok: true });
    const third = calls.from('keep', {
      session: { tenantId: t },
      states: { third: 'on' },
      caller: staff('waiter'),
      db,
    });
    expect(await third('third', thirdCalls).add(wanted)).toMatchObject({ ok: true });
    expect(await names(t)).toEqual(['first', 'first']);
    expect(await names(other)).toEqual(['first']);
  });

  test('a refused or undone change can be tried again with the same id', async () => {
    const t = randomUUID();
    const wanted = change('later');
    expect(await asking(t, { state: 'off' })('keep', keepCalls).add(wanted)).toEqual(
      no('not_available'),
    );
    await expect(
      db.withTenant({ tenantId: t }, async (tx) => {
        await asking(t, { tx })('keep', keepCalls).add(wanted);
        throw new Error('undone');
      }),
    ).rejects.toThrow('undone');
    expect(await asking(t)('keep', keepCalls).add(wanted)).toMatchObject({ ok: true });
    expect(await names(t)).toEqual(['later']);
    const full = change('too many');
    for (let i = 0; i < 2; i++) {
      expect(await asking(t)('keep', keepCalls).add(full)).toEqual(no('full'));
    }
    const kept = await db.withTenant({ tenantId: t }, (tx) =>
      tx.select().from(data.dockChanges).where(eq(data.dockChanges.changeId, full.changeId)),
    );
    expect(kept).toEqual([]);
  });
});

describe('mistakes in a dock are found, and are not blamed on the person', () => {
  const t = randomUUID();
  const careless = (what: 'write' | 'wrong_answer' | 'call_back' | 'third') =>
    asking(t)('keep', keepCalls).careless({ do: what });

  test('a lookup cannot change anything, also not through a third dock', async () => {
    await expect(careless('write')).rejects.toMatchObject({ cause: { code: '25006' } });
    await expect(careless('third')).rejects.toMatchObject({ cause: { code: '25006' } });
    expect(await names(t)).toEqual([]);
  });

  test('wrong input, a wrong answer, a call back, a dock not named, another contract', async () => {
    const keep = asking(t)('keep', keepCalls);
    const wrong = keep.add({ changeId: 'x', name: 'y' });
    await expect(wrong).rejects.toThrow('not in the contract');
    await expect(wrong).rejects.not.toBeInstanceOf(z.ZodError);
    await expect(careless('wrong_answer')).rejects.toThrow('not in the contract');
    await expect(careless('call_back')).rejects.toThrow('while it waits');
    expect(() => asking(t)('third', thirdCalls)).toThrow('must name third');
    expect(() => asking(t)('keep', thirdCalls)).toThrow('contract of another dock');
  });

  test('a contract needs an answer for each call, with a right where staff may ask', () => {
    const one = { list: keepCalls.list } satisfies Record<string, DockCall>;
    expect(() => answerCalls(one)({} as never)).toThrow('Nothing answers list');
    expect(() => answerCalls(one)({ list: { answer: list } })).toThrow('staff right');
  });
});

test('a pretend dock from the contracts can stand in for a real one', async () => {
  const menu = fakeMenu();
  const standIn = createDockCalls([
    dock('ask', 1, ['menu']),
    standInDock({ id: 'menu', number: 2, contract: menuCalls, calls: menu.calls }),
  ]);
  const source = { session: { tenantId: randomUUID() }, caller: staff('waiter'), db };
  const ask = (state: DockState) =>
    standIn.from('ask', { ...source, states: { menu: state } })('menu', menuCalls);
  expect(await ask('on').readMenu({ channel: 'dine_in' })).toMatchObject({ ok: true });
  expect(await ask('off').readMenu({ channel: 'dine_in' })).toEqual(no('not_available'));
  menu.answerNext('readMenu', { ok: false, refusal: { reason: 'not_allowed' } });
  expect(await ask('on').readMenu({ channel: 'dine_in' })).toEqual(no('not_allowed'));
});

describe('a call that nobody waited for', () => {
  const remembered = (tenantId: string) =>
    db.withTenant({ tenantId }, (tx) => tx.select().from(data.dockChanges));

  test('a forgotten await: nothing is saved, and the change can be sent again', async () => {
    const t = randomUUID();
    const wanted = change('slow');
    for (let i = 0; i < 10; i++) {
      const work = db.withTenant({ tenantId: t }, async (tx) => {
        await insert(tx, t, 'mine');
        void asking(t, { tx })('keep', keepCalls).add(wanted);
        // Ends at another moment each time.
        for (let n = 0; n < i % 4; n++) await tx.execute('SELECT 1');
      });
      const failed = await work.then(
        () => 'saved',
        (err: Error) => `${err.message} ${String(err.cause)}`,
      );
      // With queries of its own after it, those may be what is found first.
      expect(failed).toMatch(i % 4 === 0 ? /not awaited/ : /not awaited|beside an inner/);
    }
    expect(await names(t)).toEqual([]);
    expect(await remembered(t)).toEqual([]);
    expect(await asking(t)('keep', keepCalls).add(wanted)).toMatchObject({ ok: true });
    expect(await names(t)).toEqual(['slow']);
  });

  test('a caught Promise.all: all or nothing', async () => {
    const t = randomUUID();
    const wanted = change('slow');
    const work = db.withTenant({ tenantId: t }, async (tx) => {
      const keep = asking(t, { tx })('keep', keepCalls);
      await Promise.all([keep.add({ changeId: 'x', name: 'wrong' }), keep.add(wanted)]).catch(
        () => undefined,
      );
    });
    await expect(work).rejects.toThrow('not awaited');
    expect(await names(t)).toEqual([]);
    expect(await asking(t)('keep', keepCalls).add(wanted)).toMatchObject({ ok: true });
  });

  test('a dock that does so while it answers is undone, and only that', async () => {
    const t = randomUUID();
    await db.withTenant({ tenantId: t }, async (tx) => {
      await insert(tx, t, 'mine');
      const keep = asking(t, { tx })('keep', keepCalls);
      await expect(keep.add(change('forgetful'))).rejects.toThrow('not awaited');
    });
    expect(await names(t)).toEqual(['mine']);
  });

  test('a call begun after the end is refused, and does not stop the server', async () => {
    const t = randomUUID();
    let late: Promise<unknown> | undefined;
    await db.withTenant({ tenantId: t }, async (tx) => {
      const keep = asking(t, { tx })('keep', keepCalls);
      late = new Promise((r) => setTimeout(r, 30)).then(() => keep.add(change('late')));
      late.catch(() => undefined);
    });
    await expect(late).rejects.toThrow('had ended');
    expect(await names(t)).toEqual([]);
  });

  test('own work beside a call: all is saved, or nothing', async () => {
    for (const wanted of ['too many', 'theirs']) {
      for (let queries = 0; queries < 6; queries++) {
        const t = randomUUID();
        const own = async (tx: Tx) => {
          for (let n = 0; n < queries; n++) await tx.execute('SELECT 1');
          await insert(tx, t, 'mine');
        };
        const work = db.withTenant({ tenantId: t }, async (tx) => {
          const call = asking(t, { tx })('keep', keepCalls).add(change(wanted));
          // Also when the dock does not look at what failed.
          await Promise.allSettled([own(tx), call]);
        });
        const saved = await work.then(
          () => true,
          () => false,
        );
        if (queries > 2) expect(saved).toBe(false);
        const whole = wanted === 'theirs' ? ['mine', 'theirs'] : ['mine'];
        expect(await names(t)).toEqual(saved ? whole : []);
      }
    }
  });

  test('a dock that fails while its own call is running is undone, and only that', async () => {
    const t = randomUUID();
    await db.withTenant({ tenantId: t }, async (tx) => {
      await insert(tx, t, 'mine');
      const keep = asking(t, { tx })('keep', keepCalls);
      await expect(keep.add(change('gives up'))).rejects.toThrow('gave up');
      await insert(tx, t, 'after');
    });
    expect(await names(t)).toEqual(['after', 'mine']);
  });

  test('undoing something else at the same moment never leaves half a call', async () => {
    const t = randomUUID();
    const work = db.withTenant({ tenantId: t }, async (tx) => {
      const mine = tx.transaction(async (inner) => {
        await insert(inner, t, 'mine');
        throw new Error('undo mine');
      });
      await Promise.allSettled([asking(t, { tx })('keep', keepCalls).add(change('theirs')), mine]);
    });
    await work.catch(() => undefined);
    expect(await names(t)).toHaveLength((await remembered(t)).length);
  });
});

describe('the lock on a sitting', () => {
  test('a table is freed or gets the order, never both', async () => {
    const free = async (t: string, sitting: string) =>
      db.withTenant({ tenantId: t }, async (tx) => {
        await lockSittings(tx, { tenantId: t }, [sitting]);
        const found = await asking(t, { tx })('keep', keepCalls).list({});
        if (found.ok && found.value.includes('order')) return 'kept';
        await insert(tx, t, 'ended');
        return 'freed';
      });
    const order = async (t: string, sitting: string) =>
      db.withTenant({ tenantId: t }, async (tx) => {
        await lockSittings(tx, { tenantId: t }, [sitting.toUpperCase()]);
        const found = await asking(t, { tx })('keep', keepCalls).list({});
        if (found.ok && found.value.includes('ended')) return 'refused';
        await asking(t, { tx })('keep', keepCalls).add(change('order'));
        return 'taken';
      });
    const seen = new Set<string>();
    for (let round = 0; round < 40; round++) {
      const [t, sitting] = [randomUUID(), randomUUID()];
      const both =
        round % 2 === 0
          ? [free(t, sitting), order(t, sitting)]
          : [order(t, sitting), free(t, sitting)];
      seen.add((await Promise.all(both)).sort().join(' '));
      expect(await names(t)).toHaveLength(1);
    }
    expect([...seen].sort()).toEqual(['freed refused', 'kept taken']);
  });

  test('two restaurants never wait for each other, and several are locked in one order', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const [t, elsewhere] = [randomUUID(), randomUUID()];
    await db.withTenant({ tenantId: t }, async (tx) => {
      await lockSittings(tx, { tenantId: t }, [a, b]);
      await other.withTenant({ tenantId: elsewhere }, (its) =>
        lockSittings(its, { tenantId: elsewhere }, [a, b]),
      );
    });
    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        db.withTenant({ tenantId: t }, (tx) =>
          lockSittings(tx, { tenantId: t }, n % 2 === 0 ? [a, b] : [b, a]),
        ),
      ),
    );
  });
});
