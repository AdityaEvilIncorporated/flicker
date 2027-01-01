import { createHash } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { Channel } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import type { PriceSet } from './input';

/** When it was last marked, and by whom. Both are null until the first mark. */
interface Marked {
  readonly soldOut: boolean;
  readonly soldOutAt: string | null;
  readonly soldOutBy: string | null;
}
interface Versioned {
  readonly id: string;
  readonly name: string;
  readonly version: number;
}
export type Category = Versioned;
export interface Tax extends Versioned {
  readonly taxClass: string;
}
export interface TimedMenu extends Versioned {
  readonly fromMinute: number;
  readonly toMinute: number;
  readonly days: readonly number[];
  readonly itemIds: readonly string[];
}
export interface Variant extends Marked, PriceSet {
  readonly id: string;
  readonly name: string;
}
export interface Choice extends Marked {
  readonly id: string;
  readonly name: string;
  readonly pricePaise: number;
}
export interface Group {
  readonly id: string;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly choices: readonly Choice[];
}
export interface Item extends Versioned, Marked {
  readonly categoryId: string;
  readonly taxId: string;
  readonly photoId: string | null;
  readonly description: string | null;
  readonly diet: 'veg' | 'egg' | 'non_veg';
  readonly soldBy: 'piece' | 'weight';
  readonly channels: readonly Channel[];
  readonly prices: PriceSet | null;
  readonly archived: boolean;
  readonly variants: readonly Variant[];
  readonly groups: readonly Group[];
  readonly parts: readonly { readonly itemId: string; readonly count: number }[];
  /** Only in a menu read `here`: this outlet does not sell it. */
  readonly leftOut?: true;
}
export interface Menu {
  /** The last change to the menu, sold-out marks aside. Null for a menu nobody has touched. */
  readonly revision: string | null;
  readonly categories: readonly Category[];
  readonly taxes: readonly Tax[];
  readonly timedMenus: readonly TimedMenu[];
  readonly items: readonly Item[];
}

export interface LoadOptions {
  /** Only these items and what they contain, for pricing an order. */
  readonly itemIds?: readonly string[];
  /** This item as well, although it is archived. */
  readonly archivedId?: string;
  /** With the own prices of this outlet, and its left-out dishes marked. Otherwise as all share it. */
  readonly here?: boolean;
}

/** What is different at the outlet of the transaction. */
interface AtOutlet {
  /** Not the first. The sold-out marks on the dishes are those of the first. */
  readonly another: boolean;
  readonly rows: readonly (Marked & {
    readonly targetId: string;
    readonly leftOut: boolean;
    readonly prices: PriceSet | null;
  })[];
}

const UNMARKED: Marked = { soldOut: false, soldOutAt: null, soldOutBy: null };

function asAtOutlet(menu: Menu, { another, rows }: AtOutlet, here: boolean): Menu {
  if (!another && (!here || rows.length === 0)) return menu;
  const byId = new Map(rows.map((row) => [row.targetId, row]));
  const marks = <T extends Marked & { readonly id: string }>(thing: T): T => {
    if (!another) return thing;
    const { soldOut, soldOutAt, soldOutBy } = byId.get(thing.id) ?? UNMARKED;
    return { ...thing, soldOut, soldOutAt, soldOutBy };
  };
  const own = (id: string) => (here ? (byId.get(id)?.prices ?? null) : null);
  return {
    ...menu,
    items: menu.items.map((item) => ({
      ...marks(item),
      prices: item.prices === null ? null : (own(item.id) ?? item.prices),
      variants: item.variants.map((v) => ({ ...marks(v), ...own(v.id) })),
      groups: item.groups.map((g) => ({ ...g, choices: g.choices.map(marks) })),
      ...(here && byId.get(item.id)?.leftOut === true ? { leftOut: true as const } : {}),
    })),
  };
}

const list = (objects: SQL) => sql`coalesce((${objects}), '[]'::jsonb)`;
const marked = (row: SQL) =>
  sql`'soldOut', ${row}.sold_out, 'soldOutAt', ${row}.sold_out_at, 'soldOutBy', ${row}.sold_out_by`;
const prices = (row: SQL) =>
  sql`'pricePaise', ${row}.price_paise, 'parcelPaise', ${row}.parcel_paise, 'deliveryPaise', ${row}.delivery_paise`;
export const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

/**
 * The menu without what is archived, in the order people see it. It is one statement on purpose:
 * read in several, a price could come from before an edit and its variants from after it.
 */
export async function loadMenu(
  tx: Tx,
  { tenantId }: TenantSession,
  { itemIds, archivedId, here = false }: LoadOptions = {},
): Promise<Menu> {
  const live = (row: SQL) => sql`${row}.tenant_id = ${tenantId} AND ${row}.archived_at IS NULL`;
  const i = sql.raw('i');
  const wanted =
    itemIds === undefined
      ? sql``
      : sql`AND (i.id = ANY (${uuids(itemIds)}) OR i.id IN (
          SELECT p.item_id FROM dk_menu_combo_parts p
           WHERE p.tenant_id = ${tenantId} AND p.combo_id = ANY (${uuids(itemIds)})))`;
  const { rows } = await tx.execute<{ menu: Menu; outlet: AtOutlet }>(sql`
    WITH i AS MATERIALIZED (
      SELECT * FROM dk_menu_items i
       WHERE i.tenant_id = ${tenantId}
         AND (i.archived_at IS NULL ${archivedId === undefined ? sql`` : sql`OR i.id = ${archivedId}`})
         ${wanted}
    )
    SELECT jsonb_build_object(
      'revision', (
        SELECT h.id FROM dk_menu_changes h
         WHERE h.tenant_id = ${tenantId} AND h.action <> 'mark_sold_out'
         ORDER BY h.created_at DESC LIMIT 1),
      'categories', ${list(sql`
        SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'version', c.version)
                         ORDER BY c.position, c.created_at, c.id)
          FROM dk_menu_categories c WHERE ${live(sql.raw('c'))}`)},
      'taxes', ${list(sql`
        SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'version', x.version,
                                            'taxClass', x.tax_class) ORDER BY x.created_at, x.id)
          FROM dk_menu_taxes x WHERE ${live(sql.raw('x'))}`)},
      'timedMenus', ${list(sql`
        SELECT jsonb_agg(jsonb_build_object(
                 'id', m.id, 'name', m.name, 'version', m.version, 'days', m.days,
                 'fromMinute', m.from_minute, 'toMinute', m.to_minute,
                 'itemIds', ${list(sql`
                   SELECT jsonb_agg(l.item_id ORDER BY l.item_id) FROM dk_menu_timed_items l
                     JOIN i ON i.id = l.item_id
                    WHERE l.tenant_id = ${tenantId} AND l.timed_menu_id = m.id`)})
                 ORDER BY m.from_minute, m.created_at, m.id)
          FROM dk_menu_timed_menus m WHERE ${live(sql.raw('m'))}`)},
      'items', ${list(sql`
        SELECT jsonb_agg(jsonb_build_object(
                 'id', i.id, 'name', i.name, 'version', i.version, 'categoryId', i.category_id,
                 'taxId', i.tax_id, 'photoId', i.photo_id, 'description', i.description,
                 'diet', i.diet, 'soldBy', i.sold_by, 'channels', i.channels, ${marked(i)},
                 'archived', i.archived_at IS NOT NULL,
                 'prices', CASE WHEN i.price_paise IS NOT NULL
                                THEN jsonb_build_object(${prices(i)}) END,
                 'variants', ${list(sql`
                   SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name,
                                      ${prices(sql.raw('v'))}, ${marked(sql.raw('v'))})
                                    ORDER BY v.position, v.id)
                     FROM dk_menu_variants v WHERE ${live(sql.raw('v'))} AND v.item_id = i.id`)},
                 'groups', ${list(sql`
                   SELECT jsonb_agg(jsonb_build_object(
                            'id', g.id, 'name', g.name, 'min', g.min_count, 'max', g.max_count,
                            'choices', ${list(sql`
                              SELECT jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
                                       'pricePaise', o.price_paise, ${marked(sql.raw('o'))})
                                     ORDER BY o.position, o.id)
                                FROM dk_menu_choices o
                               WHERE ${live(sql.raw('o'))} AND o.group_id = g.id`)})
                          ORDER BY g.position, g.id)
                     FROM dk_menu_groups g WHERE ${live(sql.raw('g'))} AND g.item_id = i.id`)},
                 'parts', ${list(sql`
                   SELECT jsonb_agg(jsonb_build_object('itemId', p.item_id, 'count', p.count)
                                    ORDER BY p.position, p.id)
                     FROM dk_menu_combo_parts p
                    WHERE p.tenant_id = ${tenantId} AND p.combo_id = i.id`)})
                 ORDER BY i.position, i.created_at, i.id)
          FROM i`)}
    ) AS menu, jsonb_build_object(
      'another', app.own_outlet() IS NOT NULL,
      'rows', ${list(sql`
        SELECT jsonb_agg(jsonb_build_object(
                 'targetId', x.target_id, 'leftOut', x.left_out, ${marked(sql.raw('x'))},
                 'prices', CASE WHEN x.price_paise IS NOT NULL
                                THEN jsonb_build_object(${prices(sql.raw('x'))}) END))
          FROM dk_menu_outlet_items x
         WHERE x.tenant_id = ${tenantId} AND x.outlet_id = (SELECT app.outlet_id())`)}
    ) AS outlet`);
  const [found] = rows;
  if (found === undefined) throw new Error('The menu could not be read');
  return asAtOutlet(found.menu, found.outlet, here);
}

/** Why a change was not saved. Nothing of it was: throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export interface ChangeRequest {
  /** Made by the device, once for each change. A retry sends the same one. */
  readonly changeId: string;
  readonly action: string;
  /** Everything asked for. The same id with something else is a mistake, not a retry. */
  readonly request: unknown;
}

/** Changes to one restaurant's menu take turns, so every check here still holds when it is saved. */
export async function lockMenu(tx: Tx, { tenantId }: TenantSession): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`menu:${tenantId}`}, 0))`);
}

/** Runs a change once. The same change sent again does nothing and gets the first answer. */
export async function changeOnce<T extends object>(
  tx: Tx,
  session: TenantSession,
  { changeId, action, request }: ChangeRequest,
  work: () => Promise<T>,
): Promise<{ answer: T; repeat: boolean }> {
  const { tenantId } = session;
  await lockMenu(tx, session);
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const [earlier] = await tx
    .select()
    .from(t.changes)
    .where(and(eq(t.changes.tenantId, tenantId), eq(t.changes.id, changeId)));
  if (earlier !== undefined) {
    if (earlier.action !== action || earlier.requestHash !== requestHash) refuse('id_used');
    return { answer: earlier.answer as T, repeat: true };
  }
  const answer = await work();
  await tx.insert(t.changes).values({ tenantId, id: changeId, action, requestHash, answer });
  return { answer, repeat: false };
}

/** The live record, if it is still the version the person edited. */
export function current<R extends { id: string; version: number }>(
  records: readonly R[],
  id: string,
  version: number,
): R {
  const record = records.find((r) => r.id === id);
  if (record === undefined) throw new AppError('NOT_FOUND');
  if (record.version !== version) refuse('changed_by_someone', { version: record.version });
  return record;
}
