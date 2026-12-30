import type { QrKind } from '@flicker/station/qr';
import { offlineBodies, type BodyOf, type MenuKind } from '../offline-bodies';
import { differences, linesOfItem, linesOfTimed } from './differences';
import { REASONS } from './staff/reasons';

/** How menu changes that a device saved look in the list of saved records, and passed on by QR. */

const define = <K extends MenuKind>(kind: K, more: Omit<QrKind<BodyOf<K>>, 'kind' | 'body'>) =>
  ({ kind, body: offlineBodies[kind], ...more }) as unknown as QrKind;
const textLines = (texts: readonly string[]) => texts.map((text) => ({ text }));

/** A price is a manager's to change, also when it comes in by QR. */
const priceChange = (name: string, texts: readonly string[]) =>
  texts.length === 0
    ? undefined
    : { action: 'prices.override', text: `${name}: ${texts.join(' · ')}` };
const nothing = new Map();
const newPrices = (record: BodyOf<'menu.item.add'>['record']) =>
  differences(nothing, linesOfItem(record), { pricesOnly: true })
    .filter((text) => text.includes('₹'))
    .map((text) => text.replace(/, new$/, ''));

export const kinds: readonly QrKind[] = [
  define('menu.item.add', {
    view: ({ record }) => ({
      title: `New item: ${record.name}`,
      lines: textLines(newPrices(record)),
    }),
    approval: ({ record }) => priceChange(record.name, newPrices(record)),
  }),
  define('menu.item.edit', {
    view: ({ was, record }) => ({
      title: `Changed: ${was.name}`,
      lines: textLines(differences(linesOfItem(was), linesOfItem(record))),
    }),
    approval: ({ was, record }) =>
      priceChange(
        was.name,
        differences(linesOfItem(was), linesOfItem(record), { pricesOnly: true }),
      ),
  }),
  define('menu.item.archive', {
    view: ({ was }) => ({ title: `Archived: ${was.name}`, lines: [] }),
  }),
  define('menu.category.add', {
    view: ({ record }) => ({ title: `New category: ${record.name}`, lines: [] }),
  }),
  define('menu.category.edit', {
    view: ({ was, record }) => ({
      title: `Category ${was.name} is now ${record.name}`,
      lines: [],
    }),
  }),
  define('menu.category.archive', {
    view: ({ was }) => ({ title: `Archived category: ${was.name}`, lines: [] }),
  }),
  define('menu.timed.add', {
    view: ({ record }) => ({ title: `New timed menu: ${record.name}`, lines: [] }),
  }),
  define('menu.timed.edit', {
    view: ({ was, record }) => ({
      title: `Changed timed menu: ${was.name}`,
      lines: textLines(differences(linesOfTimed(was), linesOfTimed(record))),
    }),
  }),
  define('menu.timed.archive', {
    view: ({ was }) => ({ title: `Removed timed menu: ${was.name}`, lines: [] }),
  }),
  define('menu.stock.mark', {
    view: ({ name, soldOut }) => ({
      title: soldOut ? `Sold out: ${name}` : `Back in stock: ${name}`,
      lines: [],
    }),
  }),
];

export const reasons = REASONS;
