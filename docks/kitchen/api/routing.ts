import type { TenantSession, Tx } from '@flicker/db';
import { channel, type MenuCalls } from '@flicker/schemas';
import { eq } from 'drizzle-orm';
import * as t from '../db/schema';

interface Choice {
  readonly id: string;
  readonly name: string;
  /** What was chosen for exactly this. Null: an item goes with its category, a category to the main station. */
  readonly stationId: string | null;
}

/**
 * The menu as it is on right now, with the station of each entry. An item outside its hours is not
 * in Menu's answer, but keeps its station.
 */
export async function readRouting(
  tx: Tx,
  { tenantId }: TenantSession,
  menu: Pick<MenuCalls, 'readMenu'>,
) {
  const chosen = await tx.select().from(t.routes).where(eq(t.routes.tenantId, tenantId));
  const stationOf = new Map(chosen.map((r) => [r.id, r.stationId]));
  const entry = (id: string, name: string): Choice => ({
    id,
    name,
    stationId: stationOf.get(id) ?? null,
  });

  const categories = new Map<string, Choice & { items: Map<string, Choice> }>();
  // An item may be sold in one way only, such as parcel.
  for (const way of channel.options) {
    const answer = await menu.readMenu({ channel: way });
    if (!answer.ok) return { menu: answer.refusal.reason, categories: [] };
    for (const { categoryId, name, items } of answer.value.categories) {
      const category = categories.get(categoryId) ?? {
        ...entry(categoryId, name),
        items: new Map<string, Choice>(),
      };
      categories.set(categoryId, category);
      for (const item of items) category.items.set(item.itemId, entry(item.itemId, item.name));
    }
  }
  return {
    menu: 'on' as const,
    categories: [...categories.values()].map((c) => ({ ...c, items: [...c.items.values()] })),
  };
}
