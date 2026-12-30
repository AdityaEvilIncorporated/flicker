import { data, type TenantSession, type Tx } from '@flicker/db';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import { and, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import * as t from '../db/schema';
import { offlineBodies } from '../offline-bodies';
import { itemRecord, putOnto, same, timedRecord } from '../records';
import {
  addCategory,
  addItem,
  addTimedMenu,
  archiveCategory,
  archiveItem,
  archiveTimedMenu,
  editCategory,
  editItem,
  editTimedMenu,
  tellAll,
  type Change,
} from './changes';
import {
  categoryInput,
  itemInput,
  timedMenuInput,
  type ItemInput,
  type TimedMenuInput,
} from './input';
import { markSoldOut } from './sold-out';
import { changeOnce, loadMenu, refuse, Refused, type Menu } from './store';

/**
 * What a device may save without internet and send later. The rules are those of the routes. A change
 * never goes over what somebody else saved meanwhile: it waits until a manager has seen both.
 */

const changeOf = ({ tx, session, record, log }: SyncContext): Change => ({
  tx,
  session,
  changeId: record.id,
  tell: tellAll(tx, session, record.id),
  log: (action, details = {}) => log({ action: action as `menu.${string}`, ...details }),
});

interface Asked {
  readonly action: string;
  readonly path: string;
  readonly body: object;
}

/**
 * Saves it once, also if the same change reached the route and only its answer was lost: `asked` is
 * what the route remembers it by. What would be refused with internet waits for a manager.
 */
async function saveOnce(
  { tx, session, record }: SyncContext,
  { action, path, body }: Asked,
  work: () => Promise<object>,
): Promise<undefined> {
  try {
    const request = [`/api/docks/menu${path}`, body];
    await changeOnce(tx, session, { changeId: record.id, action, request }, work);
    return undefined;
  } catch (err) {
    if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
    if (err instanceof AppError && err.code === 'NOT_FOUND') throw new SyncHold('not_on_menu');
    throw err;
  }
}

interface Live {
  readonly id: string;
  readonly version: number;
}
type Added<R> = { readonly id: string; readonly record: R };
type Edited<R> = Added<R> & { readonly version: number };

/** One sort of record on the menu, and how the routes change it. */
interface Sort<R extends object> {
  readonly name: 'item' | 'category' | 'timed';
  readonly path: string;
  /** The end of the action's name in the routes. */
  readonly action: string;
  readonly table: typeof t.items | typeof t.categories | typeof t.timedMenus;
  readonly record: z.ZodType<R>;
  readonly find: (menu: Menu, id: string) => (Live & { readonly now: R }) | undefined;
  readonly add: (change: Change, input: Added<R>) => Promise<object>;
  readonly edit: (change: Change, input: Edited<R>) => Promise<object>;
  readonly archive: (change: Change, input: Live) => Promise<object>;
}

const find = <T extends Live, R>(list: readonly T[], id: string, recordOf: (entry: T) => R) => {
  const entry = list.find((x) => x.id === id);
  return entry && { id, version: entry.version, now: recordOf(entry) };
};

/** It was on the menu once. A record about something that never arrived must wait for it. */
async function wasThere(
  tx: Tx,
  { tenantId }: TenantSession,
  table: Sort<object>['table'],
  id: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
  return rows.length > 0;
}

/** What a held record is about. Its content was never applied, so nothing in it is certain. */
function targetOf(body: string | null): string | undefined {
  try {
    const { id } = JSON.parse(body ?? '') as { id?: unknown };
    return typeof id === 'string' ? id.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Changes that one device made to one thing build on each other. While an earlier one is held, the
 * later one waits for it, also when a manager accepts it: else the earlier one, accepted afterwards,
 * would put back what the person had corrected.
 */
async function afterEarlier(
  { tx, session, record }: SyncContext,
  name: Sort<object>['name'],
  id: string,
): Promise<void> {
  const r = data.syncRecords;
  const waiting = await tx
    .select({ body: r.body })
    .from(r)
    .where(
      and(
        eq(r.tenantId, session.tenantId),
        eq(r.status, 'held'),
        eq(r.deviceId, record.deviceId),
        inArray(r.kind, [`menu.${name}.edit`, `menu.${name}.archive`]),
        lt(r.madeAt, record.madeAt),
        ne(r.id, record.id),
      ),
    );
  if (waiting.some(({ body }) => targetOf(body) === id)) refuse('earlier_waits');
}

/** The other way round: an earlier change that arrives late never goes over a later one. */
async function beforeLater(
  { tx, session, record }: SyncContext,
  action: string,
  id: string,
): Promise<void> {
  const r = data.syncRecords;
  const [later] = await tx
    .select({ id: r.id })
    .from(r)
    .innerJoin(t.changes, and(eq(t.changes.tenantId, r.tenantId), eq(t.changes.id, r.id)))
    .where(
      and(
        eq(r.tenantId, session.tenantId),
        eq(r.deviceId, record.deviceId),
        gt(r.madeAt, record.madeAt),
        eq(t.changes.action, `edit_${action}`),
        eq(sql`${t.changes.answer}->>'id'`, id),
      ),
    )
    .limit(1);
  if (later !== undefined) refuse('later_saved');
}

function kindsOf<R extends object>(
  sort: Sort<R>,
  bodies: {
    readonly add: z.ZodType<{ record: R }>;
    readonly edit: z.ZodType<{ id: string; version: number; was: R; record: R }>;
    readonly archive: z.ZodType<{ id: string; version: number; was: R }>;
  },
) {
  const { name, path, action, table } = sort;
  const common = { dockId: 'menu', permission: 'menu.manage' } as const;
  return [
    defineSyncKind({
      ...common,
      kind: `menu.${name}.add`,
      body: bodies.add,
      save(context, { record }) {
        const input = { id: context.record.id, record };
        return saveOnce(context, { action: `add_${action}`, path, body: input }, () =>
          sort.add(changeOf(context), input),
        );
      },
    }),

    defineSyncKind({
      ...common,
      kind: `menu.${name}.edit`,
      body: bodies.edit,
      save(context, { id, version, was, record }) {
        const asked = {
          action: `edit_${action}`,
          path: `${path}/${id}`,
          body: { version, record },
        };
        return saveOnce(context, asked, async () => {
          const there = sort.find(await loadMenu(context.tx, context.session), id);
          if (there === undefined) refuse('not_on_menu');
          const wanted = putOnto(there.now, was, record);
          const isThere = wanted !== undefined && same(there.now, wanted);
          // A manager who accepts has seen both, and puts these values over the others.
          if (!isThere && !same(there.now, was) && !context.accepted) refuse('changed_by_someone');
          await afterEarlier(context, name, id);
          // Somebody else made the same change.
          if (isThere) return { id, version: there.version };
          await beforeLater(context, action, id);
          const checked = sort.record.safeParse(wanted);
          if (!checked.success) refuse('does_not_fit');
          return sort.edit(changeOf(context), {
            id,
            version: there.version,
            record: checked.data,
          });
        });
      },
    }),

    defineSyncKind({
      ...common,
      kind: `menu.${name}.archive`,
      body: bodies.archive,
      save(context, { id, version, was }) {
        const { tx, session, accepted } = context;
        const asked = {
          action: `archive_${action}`,
          path: `${path}/${id}/archive`,
          body: { version },
        };
        return saveOnce(context, asked, async () => {
          const there = sort.find(await loadMenu(tx, session), id);
          if (there === undefined) {
            if (!(await wasThere(tx, session, table, id))) refuse('not_on_menu');
            return { id };
          }
          if (!same(there.now, was) && !accepted) refuse('changed_by_someone');
          await afterEarlier(context, name, id);
          await beforeLater(context, action, id);
          return sort.archive(changeOf(context), { id, version: there.version });
        });
      },
    }),
  ];
}

export const menuSyncKinds = [
  ...kindsOf<ItemInput>(
    {
      name: 'item',
      path: '/items',
      action: 'item',
      table: t.items,
      record: itemInput,
      find: (menu, id) => find(menu.items, id, itemRecord),
      add: addItem,
      edit: editItem,
      archive: archiveItem,
    },
    {
      add: offlineBodies['menu.item.add'],
      edit: offlineBodies['menu.item.edit'],
      archive: offlineBodies['menu.item.archive'],
    },
  ),
  ...kindsOf<z.output<typeof categoryInput>>(
    {
      name: 'category',
      path: '/categories',
      action: 'category',
      table: t.categories,
      record: categoryInput,
      find: (menu, id) => find(menu.categories, id, ({ name }) => ({ name })),
      add: addCategory,
      edit: editCategory,
      archive: archiveCategory,
    },
    {
      add: offlineBodies['menu.category.add'],
      edit: offlineBodies['menu.category.edit'],
      archive: offlineBodies['menu.category.archive'],
    },
  ),
  ...kindsOf<TimedMenuInput>(
    {
      name: 'timed',
      path: '/timed-menus',
      action: 'timed_menu',
      table: t.timedMenus,
      record: timedMenuInput,
      find: (menu, id) => find(menu.timedMenus, id, timedRecord),
      add: addTimedMenu,
      edit: editTimedMenu,
      archive: archiveTimedMenu,
    },
    {
      add: offlineBodies['menu.timed.add'],
      edit: offlineBodies['menu.timed.edit'],
      archive: offlineBodies['menu.timed.archive'],
    },
  ),

  /** The later tap counts, whichever arrives first, and every mark is kept: nothing to decide. */
  defineSyncKind({
    kind: 'menu.stock.mark',
    dockId: 'menu',
    permission: 'stock.mark',
    body: offlineBodies['menu.stock.mark'],
    save(context, { targetId, soldOut, markedAt }) {
      const { tx, session, record, staffId } = context;
      const body = { targetId, soldOut, markedAt };
      return saveOnce(context, { action: 'mark_sold_out', path: '/sold-out', body }, async () => {
        // The tap came before the record, never after it, whatever the device's clock says.
        const tapped = new Date(Math.min(Date.parse(markedAt), record.madeAt.getTime()));
        const mark = { id: record.id, targetId, soldOut, markedAt: tapped, staffId };
        const answer = await markSoldOut(tx, session, mark, new Date());
        if (answer === 'not_found') refuse('not_on_menu');
        if (answer === 'id_used') refuse('id_used');
        return answer;
      });
    },
  }),
];
