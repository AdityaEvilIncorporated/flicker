/**
 * Menu import rows: every source (file, pasted cells, a typed list) becomes the same draft rows,
 * checked here and shown on one review screen. Pure code: saving is someone else's job.
 * A price is only ever what the file says. Nothing here works one out.
 */
import { gstRatesOn, parseRupees, readTaxClass } from '@flicker/money';
import {
  DATE_CELL,
  MAX_FILE_BYTES,
  MAX_ROWS,
  MenuFileError,
  TOO_MANY_ROWS,
  type TableRow,
} from './table.ts';

export const FIELDS = [
  'category',
  'item',
  'variant',
  'price',
  'parcel_price',
  'delivery_price',
  'price_per_kg',
  'unit',
  'veg',
  'gst_rate',
  'addons',
] as const;
export type MenuField = (typeof FIELDS)[number];
export const FIELD_LABEL: Record<MenuField, string> = {
  category: 'Category',
  item: 'Item',
  variant: 'Variant',
  price: 'Price',
  parcel_price: 'Parcel price',
  delivery_price: 'Delivery price',
  price_per_kg: 'Price per kg',
  unit: 'Sold by',
  veg: 'Veg / non-veg',
  gst_rate: 'GST %',
  addons: 'Add-ons',
};
export const MAX_PRICE_RUPEES = 100_000;

export interface RowIssue {
  level: 'error' | 'warn';
  field: MenuField;
  text: string;
}
/** `note` is a problem seen while reading the source, which the cells alone no longer show. */
export type DraftRow = Record<MenuField, string> & { line: number; note?: RowIssue };
export type Mapping = Record<MenuField, number | null>;

export type VegType = 'veg' | 'non-veg' | 'egg';
export interface Addon {
  name: string;
  pricePaise: number;
}
/** A row that passed every check. `null` means the file does not say. */
export interface MenuEntry {
  line: number;
  category: string;
  item: string;
  variant: string;
  /** `kg`: `pricePaise` is the price of one kilogram. */
  unit: 'each' | 'kg';
  pricePaise: number;
  parcelPricePaise: number | null;
  deliveryPricePaise: number | null;
  veg: VegType | null;
  gstPercent: number | null;
  addons: Addon[];
}
export interface CheckedRow extends DraftRow {
  issues: RowIssue[];
  /** Null when the row has an error. */
  entry: MenuEntry | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]/g, '');

/** Header names for each field. Earlier fields are matched first. */
const GUESS: Record<MenuField, string[]> = {
  price_per_kg: [
    'priceperkg',
    'priceperkilo',
    'rateperkilo',
    'perkilo',
    'rateperkg',
    'pricekg',
    'ratekg',
    'perkg',
    'perkgprice',
    'perkgrate',
    'kgprice',
    'kgrate',
  ],
  parcel_price: [
    'parcelprice',
    'parcelrate',
    'parcel',
    'takeawayprice',
    'takeawayrate',
    'takeaway',
  ],
  delivery_price: ['deliveryprice', 'deliveryrate', 'delivery'],
  gst_rate: ['gstrate', 'gst', 'gst%', 'tax', 'tax%', 'taxrate', 'gstpercent', 'taxpercent'],
  category: [
    'category',
    'categoryname',
    'section',
    'menusection',
    'group',
    'menugroup',
    'cat',
    'course',
  ],
  item: [
    'item',
    'itemname',
    'name',
    'dish',
    'dishname',
    'product',
    'productname',
    'menuitem',
    'particulars',
  ],
  variant: ['variant', 'variantname', 'size', 'portion', 'halffull', 'quantity', 'qty'],
  price: [
    'price',
    'rate',
    'mrp',
    'pricers',
    'price₹',
    'pricerupees',
    'amount',
    'sellingprice',
    'dineinprice',
    'dineinrate',
    'dinein',
    'rs',
  ],
  unit: ['unit', 'soldby', 'uom'],
  veg: ['veg', 'vegnonveg', 'vegornonveg', 'vegtype', 'foodtype', 'diet', 'type'],
  addons: ['addons', 'addon', 'extras', 'extra', 'toppings'],
};

/** A price for a weight (100 g, half a kilo) is not the price of one piece. */
const BY_WEIGHT = String.raw`per(?!piece|plate|pc|portion|item|unit)|kg|kilo|\d(g|gm|gms|grams?|ml)$`;

/** Words that must not be in a header for it to be guessed as this field by a partial match. */
const NOT: Partial<Record<MenuField, RegExp>> = {
  price: new RegExp(`cost|purchase|charge|discount|^(gst|tax)|${BY_WEIGHT}`),
  parcel_price: new RegExp(`charge|${BY_WEIGHT}`),
  delivery_price: new RegExp(`charge|time|${BY_WEIGHT}`),
  gst_rate: /price|incl|excl|amount|amt|with/,
  item: /code|id$|no$|type|categor|group/,
};

const emptyMapping = () => Object.fromEntries(FIELDS.map((f) => [f, null])) as Mapping;

/**
 * Guess which column holds which field from the header names. When two columns could be the same
 * field (`Price` and `MRP`, `Half Price` and `Full Price`) neither is taken: the user picks.
 */
export function guessMapping(header: string[]): Mapping {
  const keys = header.map((h) => {
    const full = norm(h);
    return full.replace(/^(rs|inr)(?=.)/, '').replace(/(?<=.)(rs|inr)$/, '');
  });
  const used = new Set<number>();
  const unclear = new Set<MenuField>();
  const out = emptyMapping();
  const take = (f: MenuField, found: number[]) => {
    const [only, second] = found;
    if (second !== undefined) unclear.add(f);
    else if (only !== undefined) {
      out[f] = only;
      used.add(only);
    }
  };
  const columns = (f: MenuField, matches: (key: string) => boolean) =>
    keys.flatMap((k, i) => (!used.has(i) && matches(k) ? [i] : []));
  // Exact names first for every field, so a partial match never steals another field's column.
  for (const f of Object.keys(GUESS) as MenuField[]) {
    take(
      f,
      columns(f, (k) => GUESS[f].includes(k)),
    );
  }
  for (const f of Object.keys(GUESS) as MenuField[]) {
    if (out[f] !== null || unclear.has(f) || f === 'unit' || f === 'veg') continue;
    take(
      f,
      columns(f, (k) => !NOT[f]?.test(k) && GUESS[f].some((g) => g.length > 2 && k.includes(g))),
    );
  }
  return out;
}

/** A stable key for a header row, to remember the mapping chosen for files shaped like it. */
export const headerKey = (header: string[]) => header.map(norm).join('|');

/** Rows (first = header) to draft rows with a column mapping. */
export function rowsFromTable(table: TableRow[], mapping: Mapping): DraftRow[] {
  const header = table[0];
  const width = header?.width ?? header?.cells.length ?? 0;
  return table.slice(1).map(({ line, cells, width: written = cells.length }) => {
    const row = { line } as DraftRow;
    for (const f of FIELDS) {
      const at = mapping[f];
      row[f] = at === null ? '' : (cells[at] ?? '').trim();
    }
    // Blanks count: in `1,250,` the split price pushes an empty cell past the last heading.
    // And a header ending in a comma is wider than its headings, so filled cells count too.
    if (written > width || cells.length > (header?.cells.length ?? 0)) {
      row.note = {
        level: 'error',
        field: 'price',
        text: 'This row has more cells than the header. In a CSV file, write 1250, not 1,250.',
      };
    }
    return row;
  });
}

// Indian or western comma grouping only, and "Rs" only as a word of its own, not the end of "Burgers".
const MARKER = String.raw`(?:₹|(?<![a-z])(?:rs\.?|inr))`;
const WHOLE = String.raw`(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}|\d+)`;
const PRICE = String.raw`${MARKER}?\s*${WHOLE}(?:\.(\d{1,2}))?\s*(?:/-|rs\.?)?`;
const TRAILING_PRICE = new RegExp(String.raw`^(.*?)[\s:\-–—.|]*${PRICE}\s*$`, 'id');
const PAIR = new RegExp(String.raw`^\s*([^\d₹]+?)\s*[:\-–]?\s*${PRICE}\s*$`, 'i');
const LONE_PRICE = new RegExp(String.raw`^\s*${PRICE}\s*$`, 'i');
const ENDS_IN_MARKER = new RegExp(String.raw`${MARKER}\s*$`, 'i');
/** A number joined to the price: a range, two prices, an offer or a mistyped amount. */
const JOINED = /\d\s*(?:\/-)?\s*(?:[-–—/.,+|&~×*\\]|x\b|to\b|or\b)\s*$/i;
/** A second price left in the name: `Dal ₹150 ₹260`. */
const PRICE_IN_NAME = new RegExp(String.raw`${MARKER}\s*\d|\d\s*(?:/-|₹|rs\b)`, 'i');
const MAX_LINE = 200;
const priceText = (whole = '', paise?: string) =>
  whole.replace(/,/g, '') + (paise ? `.${paise}` : '');

/** [item, variant, price]; the price is empty when the line does not say it clearly. */
type ListRow = [string, string, string];

/** The line's rows, or null when it has no price at all. */
function priced(line: string): ListRow[] | null {
  if (line.length > MAX_LINE) return null;
  // Name (A ₹1 / B ₹2)
  const br = /^(.*?)\s*\(([^)]*\d[^)]*)\)\s*$/.exec(line);
  if (br) {
    const pairs = (br[2] ?? '').split(/[/|]|,(?!\d)/).map((p) => PAIR.exec(p));
    if (pairs.length > 1 && pairs.every((m) => m !== null)) {
      return pairs.map((m) => [
        (br[1] ?? '').trim(),
        (m?.[1] ?? '').trim(),
        priceText(m?.[2], m?.[3]),
      ]);
    }
  }
  // Name (A/B) 1/2
  const split = /^(.*?)\s*\(([^)\d]+)\)\s*[:\-–]?\s*(.+)$/.exec(line);
  if (split) {
    const names = (split[2] ?? '').split('/').map((x) => x.trim());
    const prices = (split[3] ?? '').split('/').map((p) => LONE_PRICE.exec(p));
    if (names.length > 1 && names.length === prices.length && prices.every((m) => m !== null)) {
      return names.map((n, i) => [
        (split[1] ?? '').trim(),
        n,
        priceText(prices[i]?.[1], prices[i]?.[2]),
      ]);
    }
  }
  const m = TRAILING_PRICE.exec(line);
  const name = m?.[1]?.trim();
  if (!m || !name) return null;
  const before = line.slice(0, m.indices?.[2]?.[0]);
  const marked = ENDS_IN_MARKER.test(before);
  const bare = before.replace(ENDS_IN_MARKER, '');
  // Two bare numbers in a row ("150 260") could be either price.
  if (PRICE_IN_NAME.test(bare) || JOINED.test(bare) || (!marked && /\d\s+$/.test(bare))) {
    return [[line, '', '']];
  }
  return [[name, '', priceText(m[2], m[3])]];
}

/**
 * A typed list in the style of food apps: category headings on their own line, then lines like
 * `Paneer Butter Masala ₹280`, `Dal Makhani (Half ₹150 / Full ₹260)` or `Lassi (Sweet/Salted) 60/55`.
 * Rules only; anything it cannot read becomes a row with an empty price for the reviewer to fix.
 */
export function parseList(text: string): DraftRow[] {
  if (text.length > MAX_FILE_BYTES) throw new MenuFileError('The list is too long.');
  const out: DraftRow[] = [];
  let category = '';
  const lines = text
    .split(/\r?\n/)
    .map((raw, i) => ({
      line: i + 1,
      text: raw
        .replace(/^[\s•*·\-–—]+/, '')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((l) => l.text);
  if (lines.length > 2 * MAX_ROWS) throw new MenuFileError(TOO_MANY_ROWS);
  const usesMarker = new RegExp(MARKER, 'i');
  const marked = lines.some((l) => usesMarker.test(l.text));
  const add = (line: number, item: string, variant: string, price: string) => {
    if (out.length >= MAX_ROWS) throw new MenuFileError(TOO_MANY_ROWS);
    const row = { line } as DraftRow;
    for (const f of FIELDS) row[f] = '';
    out.push({ ...row, category: category || 'Menu', item, variant, price });
  };
  lines.forEach((l, i) => {
    const rows = priced(l.text);
    if (rows) {
      for (const [item, variant, price] of rows) {
        add(l.line, item, variant, price);
        // "Chicken 65" in a list that otherwise writes ₹ is probably a name, and a number left
        // in the name ("Half 150 Full 260") may be another price.
        const last = out[out.length - 1];
        const doubtful = /\d{2}/.test(item) || (marked && !usesMarker.test(l.text));
        if (last && price && doubtful) {
          last.note = {
            level: 'warn',
            field: 'price',
            text: `Check that ${price} is the right price. The line has another number or no ₹.`,
          };
        }
      }
      return;
    }
    // No price: a heading when it ends with a colon, or is short and followed by a priced line;
    // otherwise an item still to be priced.
    const next = lines[i + 1];
    if (/:$/.test(l.text) || (l.text.length <= 40 && next && priced(next.text))) {
      category = l.text.replace(/[:\-–—]+$/, '').trim();
    } else add(l.line, l.text, '', '');
  });
  return out;
}

/** "₹1,250", "Rs. 250/-", "250.5" to "1250", "250", "250.5"; anything else is returned trimmed. */
export function cleanPrice(s: string): string {
  const t = s
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/\s*(\/-|rs\.?)$/i, '')
    .trim();
  // Indian or western grouping only: "1,5" is a typo, not fifteen.
  return /^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d{1,2})?$/.test(t)
    ? t.replace(/,/g, '')
    : t;
}

const inr = (rupees: number) => `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

type Price = { paise: number } | { problem: string };
function readPrice(text: string): Price {
  const t = cleanPrice(text);
  const paise = /^\d{1,7}(\.\d{1,2})?$/.test(t) ? parseRupees(t) : null;
  if (paise === null)
    return { problem: `"${text.slice(0, 30)}" is not a price. Use a number like 250 or 250.50.` };
  if (paise === 0) return { problem: 'The price is 0. Type the real price.' };
  if (paise > MAX_PRICE_RUPEES * 100)
    return { problem: `The price is above ${inr(MAX_PRICE_RUPEES)}. Check it.` };
  return { paise };
}

const VEG: Record<string, VegType> = {
  veg: 'veg',
  v: 'veg',
  vegetarian: 'veg',
  pureveg: 'veg',
  nonveg: 'non-veg',
  nv: 'non-veg',
  nonvegetarian: 'non-veg',
  egg: 'egg',
  containsegg: 'egg',
};
const KG = new Set(['kg', 'perkg', 'kilo', 'kilogram', 'weight', 'byweight']);
const EACH = new Set([
  '',
  'each',
  'piece',
  'pc',
  'pcs',
  'plate',
  'portion',
  'nos',
  'no',
  'unit',
  'item',
]);

function readAddons(s: string): Addon[] | null {
  const out: Addon[] = [];
  for (const part of s.split(';')) {
    if (!part.trim()) continue;
    const i = part.lastIndexOf(':');
    if (i <= 0) return null;
    const name = part.slice(0, i).trim();
    const t = cleanPrice(part.slice(i + 1));
    // A free add-on is allowed.
    const paise = /^\d{1,7}(\.\d{1,2})?$/.test(t) ? parseRupees(t) : null;
    if (!name || name.length > 60 || paise === null || paise > MAX_PRICE_RUPEES * 100) return null;
    if (out.some((a) => a.name.toLowerCase() === name.toLowerCase())) return null;
    out.push({ name, pricePaise: paise });
  }
  return out;
}

/** "5", "5%", "5.0 %", "GST 5%" to 5, or null. */
function readGst(s: string): number | null {
  const m = /^(?:gst\s*@?\s*)?(\d{1,2})(?:\.0+)?\s*%?$/i.exec(s.trim());
  if (!m) return null;
  const percent = Number(m[1]);
  return percent === 0 || readTaxClass(`gst_${percent}`) ? percent : null;
}

const key = (...parts: string[]) =>
  parts.map((p) => p.trim().replace(/\s+/g, ' ').toLowerCase()).join('\u0000');
/** What makes two rows the same menu line. */
export const rowKey = (r: { category: string; item: string; variant: string }) =>
  key(r.category, r.item, r.variant);

export interface CheckOptions {
  /** The India date (YYYY-MM-DD), which decides the GST rates in force. */
  date: string;
  /** The restaurant's usual rate, used for blank GST cells. Without it they stay blank. */
  defaultGst?: number;
}

const usualGst = (rows: DraftRow[], current: readonly number[]) => {
  const byCategory = new Map<string, Map<number, number>>();
  for (const r of rows) {
    const gst = readGst(r.gst_rate);
    if (gst === null || !current.includes(gst)) continue;
    const counts = byCategory.get(key(r.category)) ?? new Map<number, number>();
    byCategory.set(key(r.category), counts.set(gst, (counts.get(gst) ?? 0) + 1));
  }
  return (category: string) =>
    [...(byCategory.get(key(category)) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0];
};

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};

/** The review screen checks. Errors keep a row out; warnings ask the reviewer to look. */
export function checkRows(rows: DraftRow[], options: CheckOptions): CheckedRow[] {
  const current = gstRatesOn(options.date);
  const categoryGst = usualGst(rows, current);
  const categoryPrices = new Map<string, number[]>();
  for (const r of rows) {
    const p = readPrice(r.price);
    if (!('paise' in p)) continue;
    const list = categoryPrices.get(key(r.category));
    if (list) list.push(p.paise);
    else categoryPrices.set(key(r.category), [p.paise]);
  }
  const medians = new Map(
    [...categoryPrices].map(([c, p]) => [c, { count: p.length, value: median(p) }]),
  );

  // Items that have a row with a variant: a plain row of the same item cannot sit beside it.
  const withVariant = new Set(rows.filter((r) => r.variant).map((r) => key(r.category, r.item)));
  const lines = new Map<string, number[]>();
  for (const r of rows) {
    const id = rowKey(r);
    const list = lines.get(id);
    if (list) list.push(r.line);
    else lines.set(id, [r.line]);
  }

  return rows.map((r) => {
    const issues: RowIssue[] = r.note ? [r.note] : [];
    const err = (field: MenuField, text: string) => issues.push({ level: 'error', field, text });
    const warn = (field: MenuField, text: string) => issues.push({ level: 'warn', field, text });
    const price = (field: MenuField): number | null => {
      if (!r[field]) return null;
      const p = readPrice(r[field]);
      if ('paise' in p) return p.paise;
      err(field, `${FIELD_LABEL[field]}: ${p.problem}`);
      return null;
    };

    if (!r.category) err('category', 'Add a category.');
    else if (r.category.length > 40) err('category', 'Category: at most 40 characters.');
    if (!r.item) err('item', 'Add the item name.');
    else if (r.item.length > 60) err('item', 'Item name: at most 60 characters.');
    if (r.variant.length > 40) err('variant', 'Variant: at most 40 characters.');

    const unitText = norm(r.unit);
    if (!KG.has(unitText) && !EACH.has(unitText)) err('unit', 'Sold by must be "kg" or "piece".');
    const perKg = price('price_per_kg');
    let main = price('price');
    let unit: MenuEntry['unit'] = KG.has(unitText) ? 'kg' : 'each';
    if (r.price && r.price_per_kg)
      err('price', 'This row has both a price and a price per kg. Keep one.');
    else if (r.price_per_kg) {
      main = perKg;
      unit = 'kg';
    } else if (!r.price) err('price', r.variant ? `Add a price for ${r.variant}.` : 'Add a price.');
    const parcel = price('parcel_price');
    const delivery = price('delivery_price');

    const usual = medians.get(key(r.category));
    if (unit === 'each' && main !== null && usual && usual.count >= 3 && main >= 10 * usual.value) {
      warn(
        'price',
        `Much higher than other items in ${r.category} (usual ${inr(usual.value / 100)}). Check for a typo.`,
      );
    }

    const vegText = norm(r.veg);
    const veg = Object.hasOwn(VEG, vegText) ? (VEG[vegText] as VegType) : null;
    if (r.veg && !veg) err('veg', 'Veg / non-veg must be "veg", "non-veg" or "egg".');

    let gst: number | null;
    if (r.gst_rate) {
      gst = readGst(r.gst_rate);
      if (gst === null)
        err('gst_rate', `GST must be a whole percentage such as ${current.join(', ')}.`);
      else if (gst === 12 && !current.includes(12)) {
        warn('gst_rate', 'The 12% GST rate ended in September 2025. Check this item’s rate.');
      } else if (!current.includes(gst)) warn('gst_rate', `${gst}% is not a usual rate. Check it.`);
    } else {
      gst = categoryGst(r.category) ?? options.defaultGst ?? null;
      if (gst !== null) warn('gst_rate', `GST filled in as ${gst}%. Check it.`);
    }

    const addons = readAddons(r.addons);
    if (!addons) err('addons', 'Add-ons must look like Extra butter:15; Raita:40.');

    // Every copy is refused: nothing says which one has the right price.
    const same = lines.get(rowKey(r)) ?? [];
    const other = same[0] === r.line ? same[1] : same[0];
    if (r.item && other !== undefined) {
      err('item', `Same as row ${other}. Remove one or change the name.`);
    }
    for (const f of FIELDS) {
      if (r[f] === DATE_CELL) {
        err(f, `${FIELD_LABEL[f]}: the cell holds a date. Type the value again as plain text.`);
      }
    }
    if (!r.variant && withVariant.has(key(r.category, r.item))) {
      err('variant', `${r.item} also has rows with a variant. Name this one, like Regular.`);
    }

    const bad = issues.some((x) => x.level === 'error');
    const entry: MenuEntry | null =
      bad || main === null || !addons
        ? null
        : {
            line: r.line,
            category: r.category,
            item: r.item,
            variant: r.variant,
            unit,
            pricePaise: main,
            parcelPricePaise: parcel,
            deliveryPricePaise: delivery,
            veg,
            gstPercent: gst,
            addons,
          };
    return { ...r, issues, entry };
  });
}

/** Columns of the sample file the user can download and fill in. All made up. */
export const SAMPLE_SHEET: string[][] = [
  [
    'Category',
    'Item',
    'Variant',
    'Price',
    'Parcel price',
    'Delivery price',
    'Price per kg',
    'Veg / non-veg',
    'GST %',
    'Add-ons',
  ],
  ['Starters', 'Paneer Tikka', 'Half', '180', '190', '210', '', 'veg', '5', ''],
  ['Starters', 'Paneer Tikka', 'Full', '320', '335', '360', '', 'veg', '5', ''],
  ['Main Course', 'Dal Makhani', '', '260', '', '', '', 'veg', '5', 'Extra butter:15'],
  ['Main Course', 'Chicken Curry', '', '340', '', '', '', 'non-veg', '5', ''],
  ['Sweets', 'Kaju Katli', '', '', '', '', '900', 'veg', '5', ''],
];
