import { describe, expect, test } from 'vitest';
import { whatsappDigits, type PublicItem, type PublicMenu } from '../client/public-menu';
import { menuLink } from '../ui/public/address';
import { orderMessage, priceOrder, whatsappAddress, type Line } from '../ui/public/order';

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
  whatsapp: '919000000001',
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

test('the printed address is the diner app’s', () => {
  const at = (hostname: string) => menuLink({ protocol: 'https:', hostname }, 'abc');
  expect(at('app.example.com')).toBe('https://order.example.com/#/d/menu/view/abc');
  expect(at('preview.flicker-app-x1.pages.dev')).toBe(
    'https://preview.flicker-order-x1.pages.dev/#/d/menu/view/abc',
  );
});
