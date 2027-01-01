import type { TenantSession, Tx } from '@flicker/db';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { sendEvent } from '@flicker/station/events';
import { tellPublic, tellScreens } from '@flicker/station/live';
import * as t from '../db/schema';
import { menuManifest } from '../manifest';
import { combosWith } from './items';
import { outIds } from './rules';
import { loadMenu, lockMenu, type Menu } from './store';

export interface SoldOutMark {
  /** The change's own id. The mark is kept under it. */
  readonly id: string;
  readonly targetId: string;
  readonly soldOut: boolean;
  /** When the person tapped, by the clock of their device. */
  readonly markedAt: Date;
  readonly staffId: string | null;
}

/** Which item this is, or whose variant or choice. */
function findTarget(menu: Menu, targetId: string) {
  for (const item of menu.items) {
    if (item.id === targetId) return { itemId: item.id, table: t.items, now: item };
    const variant = item.variants.find((v) => v.id === targetId);
    if (variant !== undefined) return { itemId: item.id, table: t.variants, now: variant };
    const choice = item.groups.flatMap((g) => g.choices).find((c) => c.id === targetId);
    if (choice !== undefined) return { itemId: item.id, table: t.choices, now: choice };
  }
  return undefined;
}

/**
 * Marks an item, variant or choice sold out, or back. The later tap wins whichever arrives first,
 * and both are kept. Answers what holds now, or why it cannot be done.
 */
export async function markSoldOut(
  tx: Tx,
  session: TenantSession,
  mark: SoldOutMark,
  now: Date,
): Promise<{ targetId: string; soldOut: boolean } | 'not_found' | 'id_used'> {
  const { tenantId } = session;
  const { targetId, soldOut, staffId } = mark;
  // One at a time: two parts of a combo coming back together must not each see the other missing.
  await lockMenu(tx, session);
  const before = await loadMenu(tx, session);
  const target = findTarget(before, targetId);
  if (target === undefined) return 'not_found';
  // This menu's own routes and calls from other docks each spot their own repeats. This is an id
  // that came through both.
  const earlier = await tx
    .select({ id: t.soldOutMarks.id })
    .from(t.soldOutMarks)
    .where(and(eq(t.soldOutMarks.tenantId, tenantId), eq(t.soldOutMarks.id, mark.id)));
  if (earlier.length > 0) return 'id_used';

  // A device with a fast clock would otherwise block every later mark.
  const markedAt = mark.markedAt > now ? now : mark.markedAt;
  const { table, itemId } = target;
  const stamp = { soldOut, soldOutAt: markedAt, soldOutBy: staffId };
  const { rows } = await tx.execute<{ id: string | null }>(sql`SELECT app.own_outlet() AS id`);
  const outletId = rows[0]?.id ?? null;
  const o = t.outletItems;
  const atAnother = (id: string) =>
    tx
      .insert(o)
      .values({ tenantId, outletId: id, targetId, ...stamp })
      .onConflictDoUpdate({
        target: [o.tenantId, o.outletId, o.targetId],
        set: { ...stamp, updatedAt: sql`now()` },
        setWhere: sql`${o.soldOutAt} IS NULL OR ${o.soldOutAt} <= ${markedAt.toISOString()}::timestamptz`,
      })
      .returning({ id: o.id });
  const atFirst = () =>
    tx
      .update(table)
      .set(stamp)
      .where(
        and(
          eq(table.tenantId, tenantId),
          eq(table.id, targetId),
          or(isNull(table.soldOutAt), lte(table.soldOutAt, markedAt)),
        ),
      )
      .returning({ id: table.id });
  // What is out at one outlet is not out at another. The dish itself says it for the first.
  const updated = await (outletId === null ? atFirst() : atAnother(outletId));
  const applied = updated.length > 0;
  await tx
    .insert(t.soldOutMarks)
    .values({ tenantId, id: mark.id, itemId, targetId, soldOut, markedAt, applied, staffId });
  if (!applied) return { targetId, soldOut: target.now.soldOut };
  if (target.now.soldOut === soldOut) return { targetId, soldOut };

  const after = await loadMenu(tx, session);
  const isOut = (menu: Menu, id: string) => {
    const item = menu.items.find((i) => i.id === id);
    return item !== undefined && outIds(item, (x) => menu.items.find((i) => i.id === x)).length > 0;
  };
  // Combos go with their parts, so a listener does not need to know what is in them.
  for (const id of [itemId, ...combosWith(after, itemId)]) {
    const [was, is] = [isOut(before, id), isOut(after, id)];
    if (was === is && id !== itemId) continue;
    await sendEvent(tx, session, menuManifest, {
      type: was === is ? 'menu.item.changed' : is ? 'menu.item.sold_out' : 'menu.item.back',
      recordId: id,
      changeId: mark.id,
    });
    tellScreens(session, menuManifest, id);
  }
  tellPublic(session, menuManifest, mark.id);
  return { targetId, soldOut };
}
