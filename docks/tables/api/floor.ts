import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { TableView } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { sendEvents } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { retireCode } from '@flicker/station/public';
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { MAX_SECTIONS, MAX_TABLES, MOST_KEPT, type AddInput, type LayoutInput } from './input';
import { askOthers, type Others } from './live';
import { partyAt, type Doing, type StaffDoing } from './parties';
import { refuse } from './store';

export interface FloorTable {
  readonly id: string;
  readonly name: string;
  readonly sectionId: string | null;
  readonly sectionName: string | null;
  readonly seats: number;
  readonly shape: t.Shape;
  readonly plan: { readonly x: number; readonly y: number } | null;
  readonly version: number;
  readonly practice: boolean;
}
export interface FloorSection {
  readonly id: string;
  readonly name: string;
  readonly version: number;
}

/**
 * Tables in use, in floor order: by section, those without one last. It never sorts by itself. The
 * practice tables come after them, and only when asked for: they are no part of the floor plan.
 */
export async function loadTables(
  tx: Tx,
  { tenantId }: TenantSession,
  which: 'real' | 'with_practice' = 'real',
): Promise<FloorTable[]> {
  const { tables, sections } = t;
  const rows = await tx
    .select({
      id: tables.id,
      name: tables.name,
      sectionId: tables.sectionId,
      sectionName: sections.name,
      seats: tables.seats,
      shape: tables.shape,
      x: tables.planX,
      y: tables.planY,
      version: tables.version,
      practice: tables.practice,
    })
    .from(tables)
    .leftJoin(
      sections,
      and(eq(sections.tenantId, tables.tenantId), eq(sections.id, tables.sectionId)),
    )
    .where(
      and(
        eq(tables.tenantId, tenantId),
        isNull(tables.archivedAt),
        which === 'real' ? eq(tables.practice, false) : undefined,
      ),
    )
    .orderBy(
      asc(tables.practice),
      sql`${sections.position} NULLS LAST`,
      sql`${sections.id} NULLS LAST`,
      asc(tables.position),
      asc(tables.id),
    );
  return rows.map(({ x, y, ...table }) => ({
    ...table,
    plan: x === null || y === null ? null : { x, y },
  }));
}

export async function loadSections(tx: Tx, { tenantId }: TenantSession): Promise<FloorSection[]> {
  const x = t.sections;
  return tx
    .select({ id: x.id, name: x.name, version: x.version })
    .from(x)
    .where(and(eq(x.tenantId, tenantId), isNull(x.archivedAt)))
    .orderBy(asc(x.position), asc(x.id));
}

export async function listTables(tx: Tx, session: TenantSession): Promise<TableView[]> {
  const tables = await loadTables(tx, session, 'with_practice');
  const rows = await tx
    .select({ tableId: t.places.tableId, sittingId: t.places.sittingId })
    .from(t.places)
    .where(
      and(
        eq(t.places.tenantId, session.tenantId),
        isNull(t.places.leftAt),
        isNull(t.places.freedAt),
      ),
    );
  const at = new Map(rows.map((row) => [row.tableId, row.sittingId]));
  return tables.map(({ id, name, sectionName, seats, practice }) => ({
    tableId: id,
    name,
    section: sectionName,
    seats,
    sittingId: at.get(id) ?? null,
    ...(practice ? { practice } : {}),
  }));
}

/** Changes to the floor plan take turns. Seating and moving parties do not wait for it. */
export async function lockFloor(tx: Tx, { tenantId }: TenantSession): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`tables:${tenantId}`}, 0))`);
}

async function tellChanged({ tx, session, changeId }: Doing, ids: readonly string[]) {
  const type = 'tables.table.changed';
  await sendEvents(tx, session, tablesManifest, { type, recordIds: ids, changeId });
  tellScreens(session, tablesManifest, changeId);
}

/** The database compares, so that capitals mean the same here and in its own rule. */
async function requireNewNames(
  { tx, session }: Doing,
  from: typeof t.tables | typeof t.sections,
  wanted: readonly { readonly id: string; readonly name: string }[],
): Promise<void> {
  if (wanted.length === 0) return;
  const pairs = sql.join(
    wanted.map((w) => sql`(${w.id}::uuid, lower(${w.name}::text))`),
    sql`, `,
  );
  const { rows } = await tx.execute<{ id: string }>(sql`
    WITH wanted (id, name) AS (VALUES ${pairs})
    SELECT w.id FROM wanted w
     WHERE EXISTS (SELECT 1 FROM ${from} f
                    WHERE f.tenant_id = ${session.tenantId} AND f.archived_at IS NULL
                      AND lower(f.name) = w.name AND f.id <> w.id)
        OR EXISTS (SELECT 1 FROM wanted o WHERE o.name = w.name AND o.id <> w.id)`);
  if (rows.length > 0) refuse('name_taken', { ids: rows.map((row) => row.id) });
}

const sectionIdsOf = (tables: readonly { readonly sectionId: string | null }[]) => [
  ...new Set(tables.flatMap((x) => (x.sectionId === null ? [] : [x.sectionId]))),
];

/** Call it after adding: refusing undoes that. Counts what is archived too. */
async function requireRoom({ tx, session }: Doing, kind: keyof typeof MOST_KEPT): Promise<void> {
  const [table, most] = [t[kind], MOST_KEPT[kind]];
  if ((await tx.$count(table, eq(table.tenantId, session.tenantId))) > most) {
    refuse('archive_full', { most });
  }
}

export async function add(doing: StaffDoing, input: AddInput): Promise<void> {
  const { tx, session } = doing;
  const { tenantId } = session;
  const sections = await loadSections(tx, session);
  const tables = await loadTables(tx, session);
  if (sections.length + input.sections.length > MAX_SECTIONS) {
    refuse('floor_full', { mostSections: MAX_SECTIONS });
  }
  if (tables.length + input.tables.length > MAX_TABLES) {
    refuse('floor_full', { mostTables: MAX_TABLES });
  }
  await requireNewNames(doing, t.sections, input.sections);
  await requireNewNames(doing, t.tables, input.tables);
  const known = new Set([...sections, ...input.sections].map((x) => x.id));
  if (!sectionIdsOf(input.tables).every((id) => known.has(id))) throw new AppError('NOT_FOUND');

  const after = async (from: typeof t.tables | typeof t.sections) => {
    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${from.position}), 0)::int` })
      .from(from)
      .where(eq(from.tenantId, tenantId));
    return (last?.position ?? 0) + 1;
  };
  if (input.sections.length > 0) {
    const first = await after(t.sections);
    const added = await tx
      .insert(t.sections)
      .values(input.sections.map((x, i) => ({ tenantId, ...x, position: first + i })))
      .onConflictDoNothing()
      .returning({ id: t.sections.id });
    if (added.length < input.sections.length) refuse('id_used');
    await requireRoom(doing, 'sections');
  }
  if (input.tables.length > 0) {
    const first = await after(t.tables);
    const added = await tx
      .insert(t.tables)
      .values(
        input.tables.map(({ plan, ...x }, i) => ({
          tenantId,
          ...x,
          planX: plan?.x ?? null,
          planY: plan?.y ?? null,
          position: first + i,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: t.tables.id });
    if (added.length < input.tables.length) refuse('id_used');
    await requireRoom(doing, 'tables');
  }
  await tellChanged(
    doing,
    input.tables.map((x) => x.id),
  );
}

/** The record in use, if it is still the version the person edited. */
function current<R extends { readonly id: string; readonly version: number }>(
  records: readonly R[],
  id: string,
  version: number,
): R {
  const record = records.find((r) => r.id === id);
  if (record === undefined) throw new AppError('NOT_FOUND');
  if (record.version !== version) refuse('changed_by_someone', { version: record.version });
  return record;
}

const next = (column: typeof t.tables.version | typeof t.sections.version) => ({
  version: sql`${column} + 1`,
  updatedAt: sql`now()`,
});
const theTable = ({ session }: Doing, id: string): SQL | undefined =>
  and(eq(t.tables.tenantId, session.tenantId), eq(t.tables.id, id));
const theSection = ({ session }: Doing, id: string): SQL | undefined =>
  and(eq(t.sections.tenantId, session.tenantId), eq(t.sections.id, id));

export async function editSection(
  doing: StaffDoing,
  id: string,
  input: { readonly version: number; readonly name: string },
): Promise<void> {
  const { tx, session } = doing;
  current(await loadSections(tx, session), id, input.version);
  await requireNewNames(doing, t.sections, [{ id, name: input.name }]);
  await tx
    .update(t.sections)
    .set({ name: input.name, ...next(t.sections.version) })
    .where(theSection(doing, id));
  // Other docks show a table with its section's name.
  const tables = await loadTables(tx, session);
  await tellChanged(
    doing,
    tables.filter((x) => x.sectionId === id).map((x) => x.id),
  );
}

export async function archiveSection(
  doing: StaffDoing,
  id: string,
  version: number,
): Promise<void> {
  const { tx, session, principal } = doing;
  current(await loadSections(tx, session), id, version);
  const left = (await loadTables(tx, session)).filter((x) => x.sectionId === id).length;
  if (left > 0) refuse('section_not_empty', { tables: left });
  await tx
    .update(t.sections)
    .set({ archivedAt: sql`now()`, ...next(t.sections.version) })
    .where(theSection(doing, id));
  await recordActivity(tx, principal, { action: 'tables.section_archived', recordId: id });
  tellScreens(session, tablesManifest, id);
}

/** Its printed code stays the same whatever changes here. */
export async function editTable(
  doing: StaffDoing,
  id: string,
  input: Pick<FloorTable, 'version' | 'name' | 'sectionId' | 'seats' | 'shape'>,
): Promise<void> {
  const { tx, session } = doing;
  const { version, ...values } = input;
  current(await loadTables(tx, session), id, version);
  await requireNewNames(doing, t.tables, [{ id, name: input.name }]);
  const { sectionId } = input;
  if (sectionId !== null) {
    const sections = await loadSections(tx, session);
    if (!sections.some((x) => x.id === sectionId)) throw new AppError('NOT_FOUND');
  }
  await tx
    .update(t.tables)
    .set({ ...values, ...next(t.tables.version) })
    .where(theTable(doing, id));
  await tellChanged(doing, [id]);
}

/** A table with a party, or with something a diner asked for there, cannot go. Its code stops. */
export async function archiveTable(
  doing: StaffDoing,
  others: Others,
  id: string,
  version: number,
): Promise<void> {
  const { tx, session, principal } = doing;
  // Waits for anyone seating a party here at this moment, and keeps the next one out.
  await tx.select({ id: t.tables.id }).from(t.tables).where(theTable(doing, id)).for('update');
  current(await loadTables(tx, session), id, version);
  await requireNobodyAt(doing, others, id);
  await putAway(doing, id);
  await recordActivity(tx, principal, { action: 'tables.table_archived', recordId: id });
  await tellChanged(doing, [id]);
}

async function requireNobodyAt({ tx, session }: Doing, others: Others, id: string): Promise<void> {
  if ((await partyAt(tx, session, id)) !== undefined) refuse('table_occupied', { tableIds: [id] });
  const live = await askOthers(others, { sittingIds: [], placeIds: [id] });
  if (live.unknown.length > 0) throw new AppError('FORBIDDEN');
  if (live.orders.length + live.waitingOrders.length + live.calls.length > 0) {
    refuse('table_in_use');
  }
}

async function putAway(doing: StaffDoing, id: string): Promise<void> {
  const { tx, principal } = doing;
  await tx
    .update(t.tables)
    .set({ archivedAt: sql`now()`, ...next(t.tables.version) })
    .where(theTable(doing, id));
  await retireCode(tx, principal, id);
}

const PRACTICE_TABLES = 2;

/**
 * The practice tables, made if there are none: two, so that a party can also be moved and joined.
 * They say so in their name, which nobody can change, because every other dock and screen shows it.
 */
export async function openPractice(doing: Doing): Promise<{ tableId: string; name: string }[]> {
  const { tx, session } = doing;
  const { tenantId } = session;
  await lockFloor(tx, session);
  const all = await loadTables(tx, session, 'with_practice');
  const there = all.filter((x) => x.practice);
  if (there.length > 0) return there.map(({ id, name }) => ({ tableId: id, name }));
  const used = new Set(all.map((x) => x.name.toLowerCase()));
  const made: { tableId: string; name: string }[] = [];
  for (let n = 1; made.length < PRACTICE_TABLES; n++) {
    const name = `Practice ${n}`;
    if (!used.has(name.toLowerCase())) made.push({ tableId: randomUUID(), name });
  }
  await tx.insert(t.tables).values(
    made.map(({ tableId, name }, position) => ({
      ...{ tenantId, id: tableId, name, position },
      seats: 4,
      practice: true,
    })),
  );
  await tellChanged(
    doing,
    made.map((x) => x.tableId),
  );
  return made;
}

/** Puts the practice tables away. Whoever is seated there for practice is freed first. */
export async function endPractice(doing: StaffDoing, others: Others): Promise<void> {
  const { tx, session } = doing;
  const ids = (await loadTables(tx, session, 'with_practice'))
    .filter((x) => x.practice)
    .map((x) => x.id)
    .sort();
  for (const id of ids) {
    await tx.select({ id: t.tables.id }).from(t.tables).where(theTable(doing, id)).for('update');
    await requireNobodyAt(doing, others, id);
    await putAway(doing, id);
  }
  if (ids.length > 0) await tellChanged(doing, ids);
}

/** Puts every table and section where the person dragged it, or nothing if the floor has changed. */
export async function arrange(doing: StaffDoing, input: LayoutInput): Promise<void> {
  const { tx, session } = doing;
  const { tenantId } = session;
  const now = await loadSections(tx, session);
  const tables = await loadTables(tx, session);
  const sections = new Set(now.map((x) => x.id));
  const before = new Map(tables.map((x) => [x.id, x]));
  const order = (
    ids: readonly string[],
    list: readonly { id: string; sectionId: string | null }[],
  ) => JSON.stringify([ids, list.map((x) => [x.id, x.sectionId])]);
  const seen = order(input.from.sectionIds, input.from.tables);
  const same =
    seen === order([...sections], tables) &&
    sections.size === input.sectionIds.length &&
    input.sectionIds.every((id) => sections.has(id)) &&
    before.size === input.tables.length &&
    input.tables.every((x) => before.has(x.id));
  if (!same) refuse('changed_by_someone');
  if (!sectionIdsOf(input.tables).every((id) => sections.has(id))) throw new AppError('NOT_FOUND');

  for (const [i, id] of input.sectionIds.entries()) {
    await tx
      .update(t.sections)
      .set({ position: i + 1 })
      .where(theSection(doing, id));
  }
  if (input.tables.length === 0) {
    tellScreens(session, tablesManifest, doing.changeId);
    return;
  }
  const ids = input.tables.map((x) => x.id);
  // In the order everyone locks tables in.
  await tx
    .select({ id: t.tables.id })
    .from(t.tables)
    .where(and(eq(t.tables.tenantId, tenantId), inArray(t.tables.id, ids)))
    .orderBy(asc(t.tables.id))
    .for('update');
  const rows = sql.join(
    input.tables.map(
      (x, i) =>
        sql`(${x.id}::uuid, ${x.sectionId}::uuid, ${x.plan?.x ?? null}::int, ${x.plan?.y ?? null}::int, ${i + 1}::int)`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE dk_tables_tables t
       SET section_id = v.section_id, plan_x = v.x, plan_y = v.y, position = v.position,
           version = t.version + CASE WHEN t.section_id IS DISTINCT FROM v.section_id THEN 1 ELSE 0 END,
           updated_at = now()
      FROM (VALUES ${rows}) AS v (id, section_id, x, y, position)
     WHERE t.tenant_id = ${tenantId} AND t.id = v.id`);
  await tellChanged(
    doing,
    input.tables.filter((x) => before.get(x.id)?.sectionId !== x.sectionId).map((x) => x.id),
  );
}

export async function areInUse(
  tx: Tx,
  { tenantId }: TenantSession,
  ids: readonly string[],
  which: 'real' | 'with_practice' = 'real',
): Promise<boolean> {
  const [found] = await tx
    .select({ total: count() })
    .from(t.tables)
    .where(
      and(
        eq(t.tables.tenantId, tenantId),
        inArray(t.tables.id, [...ids]),
        isNull(t.tables.archivedAt),
        which === 'real' ? eq(t.tables.practice, false) : undefined,
      ),
    );
  return found?.total === new Set(ids).size;
}
