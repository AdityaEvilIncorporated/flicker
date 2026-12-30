import { formatPaise } from '@flicker/money';
import type { ItemInput, TimedMenuInput } from '../api/input';

/** What is different between two versions of a record, in words. */

type Names = (id: string) => string | undefined;
interface Told {
  readonly label: string;
  /** Undefined: it cannot be told here, only that it is another one. */
  readonly text: string | undefined;
  /** To compare by, when the text is not enough. */
  readonly value?: string;
}
type Lines = ReadonlyMap<string, Told>;

const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
const SAME = 'same as dine-in';
type Prices = NonNullable<ItemInput['prices']>;
const DIETS = { veg: 'Veg', egg: 'Egg', non_veg: 'Non-veg' };
const CHANNELS = { dine_in: 'dine-in', parcel: 'parcel', delivery: 'delivery' };

function pricesOf(prices: Prices, id: string, prefix: string): [string, Told][] {
  const other = (paise: number | null) => (paise === null ? SAME : rupees(paise));
  const name = (channel: string) =>
    prefix === '' ? channel : `${prefix}, ${channel.toLowerCase()}`;
  return [
    [`${id}/dine_in`, { label: name('Dine-in'), text: rupees(prices.pricePaise) }],
    [`${id}/parcel`, { label: name('Parcel'), text: other(prices.parcelPaise) }],
    [`${id}/delivery`, { label: name('Delivery'), text: other(prices.deliveryPaise) }],
  ];
}

export function linesOfItem(item: ItemInput, names: Names = () => undefined): Lines {
  return new Map<string, Told>([
    ['name', { label: 'Name', text: item.name }],
    ...(item.prices ? pricesOf(item.prices, 'item', '') : []),
    ['soldBy', { label: 'Sold by', text: item.soldBy === 'weight' ? 'weight' : 'piece' }],
    ...item.variants.flatMap((v) => pricesOf(v, v.id, v.name)),
    ...item.groups.flatMap((g): [string, Told][] => [
      [g.id, { label: g.name, text: `pick ${g.min} to ${g.max}` }],
      ...g.choices.map((c): [string, Told] => [
        c.id,
        { label: `${g.name}, ${c.name}`, text: `+${rupees(c.pricePaise)}` },
      ]),
    ]),
    ...item.parts.map((p): [string, Told] => [
      p.itemId,
      { label: names(p.itemId) ?? 'An item of the combo', text: `${p.count} ×` },
    ]),
    ['category', { label: 'Category', text: names(item.categoryId), value: item.categoryId }],
    ['tax', { label: 'Tax', text: names(item.taxId), value: item.taxId }],
    ['diet', { label: 'Veg or non-veg', text: DIETS[item.diet] }],
    [
      'channels',
      {
        label: 'Sold for',
        text: (['dine_in', 'parcel', 'delivery'] as const)
          .filter((c) => item.channels.includes(c))
          .map((c) => CHANNELS[c])
          .join(', '),
      },
    ],
    ['description', { label: 'Description', text: item.description ?? 'none' }],
    ['photo', { label: 'Photo', text: undefined, value: item.photoId ?? '' }],
  ]);
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

export const linesOfTimed = (timed: TimedMenuInput): Lines =>
  new Map<string, Told>([
    ['name', { label: 'Name', text: timed.name }],
    ['hours', { label: 'Hours', text: `${clock(timed.fromMinute)} to ${clock(timed.toMinute)}` }],
    ['days', { label: 'Days', text: DAYS.filter((_, day) => timed.days.includes(day)).join(', ') }],
    [
      'items',
      {
        label: 'Items',
        text: undefined,
        value: [...timed.itemIds].sort().join(),
      },
    ],
  ]);

const isPrice = (key: string, { text }: Told) =>
  /\/(dine_in|parcel|delivery)$/.test(key) || text?.startsWith('+') === true;

/** One line for each thing that is not the same. `pricesOnly` leaves out what costs nothing. */
export function differences(was: Lines, now: Lines, { pricesOnly = false } = {}): string[] {
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((key) => {
    const [a, b] = [was.get(key), now.get(key)];
    const { label } = (b ?? a) as Told;
    if (pricesOnly && key !== 'tax' && ![a, b].some((x) => x && isPrice(key, x))) return [];
    // Its other prices say nothing more about a size that came or went.
    if (a === undefined) {
      return b?.text === SAME ? [] : [`${label}: ${b?.text ?? ''}, new`];
    }
    if (b === undefined) return /\/(parcel|delivery)$/.test(key) ? [] : [`${label}: taken off`];
    if (a.label !== b.label) return [`${a.label} is now ${b.label}, ${b.text ?? ''}`];
    if ((a.value ?? a.text) === (b.value ?? b.text)) return [];
    return a.text === undefined || b.text === undefined
      ? [`${label} changed`]
      : [`${label}: ${a.text} to ${b.text}`];
  });
}
