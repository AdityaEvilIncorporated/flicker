import type { DeviceRecord, OpenRecord } from '@flicker/dock-sdk/ui';
import type { BodyOf, MenuKind } from '../../offline-bodies';
import { itemRecord, putOnto, timedRecord } from '../../records';
import type { Category, HeldChange, Item, Menu, OnThisDevice, TimedMenu } from './model';

/** The menu as the server gave it, with what this device saved since. Pure, so it is tested alone. */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const noMark = { soldOut: false, soldOutAt: null };
const markOf = (list: readonly { id: string; soldOut: boolean; soldOutAt: string | null }[]) => {
  const byId = new Map(list.map((x) => [x.id, x]));
  return (id: string) => {
    const { soldOut, soldOutAt } = byId.get(id) ?? noMark;
    return { soldOut, soldOutAt };
  };
};

/** The item as it is saved, with the marks it had. */
function toItem(id: string, record: BodyOf<'menu.item.add'>['record'], was?: Item): Item {
  const size = markOf(was?.variants ?? []);
  const choice = markOf(was?.groups.flatMap((g) => g.choices) ?? []);
  return {
    ...(was ?? { version: 0, ...noMark }),
    ...record,
    id,
    variants: record.variants.map((v) => ({ ...v, ...size(v.id) })),
    groups: record.groups.map((g) => ({
      ...g,
      choices: g.choices.map((c) => ({ ...c, ...choice(c.id) })),
    })),
  };
}

/** The later tap counts, as on the server. */
function marked(item: Item, { targetId, soldOut, markedAt }: BodyOf<'menu.stock.mark'>): Item {
  const mark = <T extends { id: string; soldOutAt: string | null }>(x: T): T =>
    x.id !== targetId || (x.soldOutAt !== null && Date.parse(x.soldOutAt) > Date.parse(markedAt))
      ? x
      : { ...x, soldOut, soldOutAt: markedAt };
  return {
    ...mark(item),
    variants: item.variants.map(mark),
    groups: item.groups.map((g) => ({ ...g, choices: g.choices.map(mark) })),
  };
}

interface Entry extends OnThisDevice {
  id: string;
  version: number;
}
/** Adding, changing and archiving are the same for items, categories and timed menus. */
function changed<T extends Entry, R extends object>(
  list: readonly T[],
  what: string,
  { id, body, unsent }: { id: string; body: unknown; unsent: boolean },
  recordOf: (entry: T) => R,
  build: (id: string, record: R, was?: T) => T,
): T[] {
  if (what === 'add') {
    if (list.some((x) => x.id === id)) return [...list];
    const { record } = body as { record: R };
    return [...list, { ...build(id, record), version: 1, unsent, guessed: true, onlyHere: unsent }];
  }
  const { id: target, was, record } = body as { id: string; was: R; record: R };
  if (what === 'archive') return list.filter((x) => x.id !== target);
  if (!isObject(was) || !isObject(record)) throw new Error('Not a change this app knows');
  return list.map((x) => {
    const next = x.id === target ? putOnto(recordOf(x), was, record) : undefined;
    if (next === undefined) return x;
    return {
      ...build(x.id, next, x),
      version: x.version + 1,
      unsent: unsent || x.unsent === true,
      guessed: true,
    };
  });
}

const toCategory = (id: string, { name }: { name: string }, was?: Category): Category => ({
  ...(was ?? { version: 0 }),
  id,
  name,
});
const toTimed = (id: string, r: ReturnType<typeof timedRecord>, was?: TimedMenu): TimedMenu => ({
  ...(was ?? { version: 0 }),
  ...r,
  id,
});

function apply(menu: Menu, kind: string, record: Parameters<typeof changed>[2]): Menu {
  const [, sort, what = ''] = kind.split('.');
  if (sort === 'stock') {
    const body = record.body as BodyOf<'menu.stock.mark'>;
    return { ...menu, items: menu.items.map((item) => marked(item, body)) };
  }
  if (sort === 'item') {
    return {
      ...menu,
      items: changed<Item, ReturnType<typeof itemRecord>>(
        menu.items,
        what,
        record,
        itemRecord,
        toItem,
      ),
    };
  }
  if (sort === 'category') {
    const nameOnly = ({ name }: Category) => ({ name });
    return {
      ...menu,
      categories: changed(menu.categories, what, record, nameOnly, toCategory),
    };
  }
  if (sort === 'timed') {
    return { ...menu, timedMenus: changed(menu.timedMenus, what, record, timedRecord, toTimed) };
  }
  return menu;
}

export interface OnDevice {
  /** When the answer with this menu was asked for. */
  loadedAt: number | undefined;
  /** What this device saved, oldest first. */
  records: readonly DeviceRecord[];
  /** What the server holds, of any device. */
  open: readonly OpenRecord[];
}

/**
 * The menu of one answer, with what this device knows and that answer does not. What the server took
 * before it gave the answer is in there already. What it holds is not on the menu: the item says so.
 */
export function withDevice(from: Menu, { loadedAt, records, open }: OnDevice): Menu {
  let menu = from;
  for (const { id, kind, body, state, sentAt, outcome } of records) {
    if (state === 'sent') {
      const isNews = loadedAt !== undefined && sentAt !== undefined && sentAt >= loadedAt;
      if (outcome?.status !== 'saved' || !isNews) continue;
    } else if (state !== 'waiting') continue;
    if (!isObject(body)) continue;
    try {
      menu = apply(menu, kind, { id, body, unsent: state === 'waiting' });
    } catch {
      // Made by an older or newer app: the list of saved records still shows it.
    }
  }

  const held = new Map<string, HeldChange[]>();
  // The server names the newest first. People read them in the order they were made.
  const inOrder = [...open].sort((a, b) => Date.parse(a.madeAt) - Date.parse(b.madeAt));
  for (const { id, kind, status, body } of inOrder) {
    const known: MenuKind[] = ['menu.item.edit', 'menu.item.archive'];
    if (status !== 'held' || !known.includes(kind as MenuKind)) continue;
    // The server may keep the content to itself. This device then goes by its own copy.
    const said = body ?? records.find((r) => r.id === id)?.body;
    if (!isObject(said) || !isObject(said['was'])) continue;
    const { id: itemId, was, record } = said as unknown as HeldChange;
    held.set(itemId, [...(held.get(itemId) ?? []), { id, was, record }]);
  }
  const refused = records.filter((r) => r.state === 'stuck').length;
  const toCheck = open.filter((r) => r.status === 'held').length + refused;
  if (toCheck === 0) return menu;
  return {
    ...menu,
    toCheck,
    items: menu.items.map((item) => {
      const changes = held.get(item.id);
      return changes ? { ...item, held: changes } : item;
    }),
  };
}
