import type { TenantSession, Tx } from '@flicker/db';
import type { CallAnswer, CallInput, menuCalls } from '@flicker/schemas';
import { lookUp, menuNow, priceLine } from './rules';
import { loadMenu } from './store';

type Input<K extends keyof typeof menuCalls> = CallInput<(typeof menuCalls)[K]>;
type Answer<K extends keyof typeof menuCalls> = CallAnswer<(typeof menuCalls)[K]>;

/** Where signed-in staff get a photo. Diners need an address of their own (T-040). */
export const staffPhotoUrl = (photoId: string) => `/api/docks/menu/photos/${photoId}`;

/** The whole menu that is on right now, for one way of selling. */
export async function readMenu(
  tx: Tx,
  session: TenantSession,
  { channel }: Input<'readMenu'>,
  now: Date,
  photoUrl = staffPhotoUrl,
): Promise<Answer<'readMenu'>> {
  const menu = await loadMenu(tx, session, { here: true });
  return { ok: true, value: { channel, categories: menuNow(menu, channel, now, photoUrl) } };
}

/** Prices a list, or refuses all of it with everything that is wrong. */
export async function priceItems(
  tx: Tx,
  session: TenantSession,
  { channel, items, agreed }: Input<'priceItems'>,
  now: Date,
): Promise<Answer<'priceItems'>> {
  const itemIds = [...new Set(items.map((i) => i.itemId))];
  const find = lookUp(await loadMenu(tx, session, { itemIds, here: true }), now);
  const before = new Map(agreed.map((a) => [a.lineId, a]));

  const lines = [];
  const problems = [];
  for (const chosen of items) {
    const line = priceLine(chosen, channel, find);
    if (Array.isArray(line)) {
      problems.push(...line);
      continue;
    }
    const was = before.get(line.lineId) ?? line;
    if (was.linePaise === line.linePaise && was.taxClass === line.taxClass) {
      lines.push(line);
      continue;
    }
    problems.push({
      lineId: line.lineId,
      problem: 'price_changed' as const,
      wasPaise: was.linePaise,
      nowPaise: line.linePaise,
      wasTaxClass: was.taxClass,
      nowTaxClass: line.taxClass,
    });
  }
  if (problems.length > 0) return { ok: false, refusal: { reason: 'items_refused', problems } };
  return { ok: true, value: { lines, totalPaise: lines.reduce((sum, l) => sum + l.linePaise, 0) } };
}
