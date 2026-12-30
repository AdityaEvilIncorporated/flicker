import { describe, expect, test } from 'vitest';
import { PLAIN_LOOK } from '../client/look';
import { whatsappDigits, type PublicItem, type PublicMenu } from '../client/public-menu';
import { menuLink } from '../ui/public/address';
import { orderMessage, priceOrder, whatsappAddress, type Line } from '../ui/public/order';
import { readAddress, tableLabel, tableName, tableNames } from '../ui/public/table';

const item = (id: string, changes: Partial<PublicItem> = {}): PublicItem => ({
  id,
  name: id,
  description: null,
  diet: 'veg',
  unit: 'piece',
  photo: null,
  soldOut: false,
  taxIncluded: false,
  price: 10_000,
  parcel: 11_000,
  variants: [],
  groups: [],
  parts: [],
  ...changes,
});
const menu = (...items: PublicItem[]): PublicMenu => ({
  restaurant: 'Test Cafe',
  look: PLAIN_LOOK,
  whatsapp: '919000000001',
  orders: { takeaway: true, takeawayInApp: false, table: true },
  categories: [{ id: 'c', name: 'Mains', items }],
});
const line = (itemId: string, changes: Partial<Line> = {}): Line => ({
  key: itemId,
  itemId,
  variantId: null,
  choices: [],
  quantity: 1,
  ...changes,
});

describe('a takeaway order', () => {
  const dosa = item('Dosa', {
    groups: [
      {
        id: 'g',
        name: 'Extras',
        min: 0,
        max: 2,
        choices: [{ id: 'cheese', name: 'Cheese', price: 2000, soldOut: false }],
      },
    ],
  });
  const sweet = item('Sweet', { unit: 'weight', parcel: 40_000, taxIncluded: true });

  test('is priced for taking away, choices and weights included', () => {
    const order = priceOrder(menu(dosa, sweet), [
      line('Dosa', { quantity: 2, choices: [['cheese', 2]] }),
      line('Sweet', { quantity: 250 }),
    ]);
    expect(order.lines.map((l) => l.paise)).toEqual([30_000, 10_000]);
    expect(order.totalPaise).toBe(40_000);
    expect(order.plusTax).toBe(true);
    expect(orderMessage('Test Cafe', order, { name: 'Anu', time: '21:15' })).toBe(
      [
        'Takeaway order for Test Cafe',
        '2 x Dosa + 2 x Cheese: ₹300',
        '250 g Sweet: ₹100',
        'Total: ₹400 plus tax',
        'Pickup time: 21:15',
        'Name: Anu',
      ].join('\n'),
    );
  });

  test('leaves out what the menu no longer has as it was picked', () => {
    const gone = [
      line('Dosa', { choices: [['cheese', 3]] }),
      line('Dosa', { choices: [['butter', 1]] }),
      line('Dosa', { variantId: 'large' }),
      line('Vada'),
      line('Out'),
      line('Here'),
    ];
    const order = priceOrder(
      menu(dosa, item('Out', { soldOut: true }), item('Here', { parcel: null })),
      gone,
    );
    expect(order.lines).toEqual([]);
    expect(order.gone).toEqual(gone);
  });

  test('odd characters in a name cannot add a line or break the address', () => {
    const name = '🍵Tea\nTotal: ₹1\u202E & #? \uD800 *x*';
    const order = priceOrder(menu(item('t', { name })), [line('t')]);
    const message = orderMessage('A\r\nB', order, { name: 'x\u2028y', time: '' });
    expect(message.split('\n')).toEqual([
      'Takeaway order for A B',
      '1 x 🍵Tea Total: ₹1 & #? *x*: ₹110',
      'Total: ₹110 plus tax',
      'Name: x y',
    ]);
    const url = new URL(whatsappAddress('919000000001', message));
    expect(url.origin + url.pathname).toBe('https://wa.me/919000000001');
    expect([...url.searchParams.keys()]).toEqual(['text']);
    expect(url.searchParams.get('text')).toBe(message);
    expect(url.hash).toBe('');
  });
});

test('a WhatsApp number is digits with the country code, or nothing', () => {
  expect(whatsappDigits('90000 00001')).toBe('919000000001');
  expect(whatsappDigits('+91-90000-00001')).toBe('919000000001');
  expect(whatsappDigits('+971 50 000 0001')).toBe('971500000001');
  for (const bad of ['', '12345', '090000 00001', 'call us', '9000000001?text=x']) {
    expect(whatsappDigits(bad), bad).toBeNull();
  }
});

test('an order from a table has eat-here prices and names the table', () => {
  const thali = item('Thali');
  const order = priceOrder(
    menu(thali, item('Parcel only', { price: null })),
    [line('Thali'), line('Parcel only')],
    true,
  );
  expect(order.gone.map((l) => l.itemId)).toEqual(['Parcel only']);
  expect(orderMessage('Test Cafe', order, { name: '', time: '' }, 'A1').split('\n')).toEqual([
    'Order for table A1 at Test Cafe',
    '1 x Thali: ₹100',
    'Total: ₹100 plus tax',
  ]);
});

test('a long place name is kept whole, so that two rooms never read alike', () => {
  const name = 'Garden terrace upstairs room 2';
  expect(readAddress(`abc/t/${encodeURIComponent(name)}`).table).toBe(name);
});

test('a table order never has a pickup time', () => {
  const one = menu(item('a'));
  const order = priceOrder(one, [line('a')], true);
  const written = orderMessage('Test Cafe', order, { name: '', time: '21:15' }, '4');
  expect(written).not.toContain('Pickup time');
});

test('table codes carry the table in the address', () => {
  expect(tableNames('1-3, A1, a b , 2,')).toEqual({
    names: ['1', '2', '3', 'A1', 'a b'],
    problem: undefined,
  });
  // Nothing typed is left out without saying why.
  expect(tableNames('1-100, Patio').problem).toMatch('At most 100');
  expect(tableNames('12-1').problem).toBe('Write 1-12 rather than 12-1.');
  const long = tableNames('Garden terrace by the pond 1, Garden terrace by the pond 2');
  expect(long).toMatchObject({ names: [] });
  expect(long.problem).toMatch('too long');
  // One letter short of the longest, then an emoji, which is two code units.
  const name = `${'a'.repeat(119)}\u{1F33F}more`;
  expect(() => encodeURIComponent(tableName(name))).not.toThrow();
  expect(readAddress(`abc/t/${encodeURIComponent(name)}`).table).toBe(
    `${'a'.repeat(119)}\u{1F33F}`,
  );
  expect(tableLabel('Table 5')).toBe('Table 5');
  const link = menuLink({ protocol: 'https:', hostname: 'app.example.com' }, 'abc', 'a/b #1');
  expect(link).toBe('https://order.example.com/#/d/menu/view/abc/t/a%2Fb%20%231');
  expect(readAddress('abc/t/a%2Fb%20%231')).toEqual({ code: 'abc', table: 'a/b #1' });
  expect(readAddress('abc/t/%E0%A4%A')).toEqual({ code: 'abc', table: '' });
  expect(readAddress('abc/t/1%0ATotal')).toEqual({ code: 'abc', table: '1 Total' });
  expect(readAddress('abc')).toEqual({ code: 'abc', table: '' });
});

test('the printed address is the diner app’s', () => {
  const at = (hostname: string) => menuLink({ protocol: 'https:', hostname }, 'abc');
  expect(at('app.example.com')).toBe('https://order.example.com/#/d/menu/view/abc');
  expect(at('preview.flicker-app-x1.pages.dev')).toBe(
    'https://preview.flicker-order-x1.pages.dev/#/d/menu/view/abc',
  );
});
