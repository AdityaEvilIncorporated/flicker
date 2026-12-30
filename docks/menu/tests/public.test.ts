import { describe, expect, test, vi } from 'vitest';
import type { PublicMenu } from '../client/public-menu';
import { testJpeg } from './jpeg';
import { menuWorld, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();

/** Someone with a printed code and no login. */
const open = async (path: string) => world.get().app.request(`/api/public/${path}`);
const menuAt = async (code: string): Promise<PublicMenu> => {
  const res = await open(`${code}/docks/menu`);
  expect(res.status).toBe(200);
  return (await res.json()) as PublicMenu;
};
const items = (menu: PublicMenu) => menu.categories.flatMap((c) => c.items);

async function withCode() {
  const place = await world.restaurant();
  const code = (await place.menu.ok('POST', '/public-code', {})) as { id: string; code: string };
  return { ...place, ...code };
}

const setNumber = (tenantId: string, number: string) =>
  world.superuser(
    `INSERT INTO dock_settings (tenant_id, dock_id, chosen)
     VALUES ($1, 'menu', jsonb_build_object('whatsappNumber', $2::text))`,
    [tenantId, number],
  );

describe('the menu behind a printed code', () => {
  test('needs no login, is the same code each time, and phones keep it a minute', async () => {
    const place = await withCode();
    await place.addItem({ name: 'Idli' });
    expect(await place.menu.ok('POST', '/public-code', {})).toEqual({
      id: place.id,
      code: place.code,
    });
    const res = await open(`${place.code}/docks/menu`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('set-cookie')).toBeNull();
    const menu = await menuAt(place.code);
    expect(menu.whatsapp).toBeNull();
    expect(items(menu).map((i) => [i.name, i.price, i.parcel, i.taxIncluded])).toEqual([
      ['Idli', 10_000, 10_000, false],
    ]);
  });

  test('says which orders come on WhatsApp, both unless the restaurant says no', async () => {
    const place = await withCode();
    expect((await menuAt(place.code)).orders).toEqual({
      takeaway: true,
      takeawayInApp: false,
      table: true,
    });
    await world.superuser(
      `INSERT INTO dock_settings (tenant_id, dock_id, chosen)
       VALUES ($1, 'menu', '{"whatsappTakeaway": false}')`,
      [place.tenantId],
    );
    expect((await menuAt(place.code)).orders).toEqual({
      takeaway: false,
      takeawayInApp: false,
      table: true,
    });
  });

  test('two restaurants never mix', async () => {
    const one = await withCode();
    const two = await withCode();
    await one.addItem({ name: 'Only at one' });
    await two.addItem({ name: 'Only at two' });
    await setNumber(one.tenantId, '9000000001');
    expect(items(await menuAt(one.code)).map((i) => i.name)).toEqual(['Only at one']);
    expect((await menuAt(one.code)).whatsapp).toBe('919000000001');
    expect(items(await menuAt(two.code)).map((i) => i.name)).toEqual(['Only at two']);
    expect((await menuAt(two.code)).whatsapp).toBeNull();
    expect((await open(`${'0'.repeat(16)}/docks/menu`)).status).toBe(404);
  });

  test('shows what is on now, marks what is out and gives both prices', async () => {
    const place = await withCode();
    await place.addItem({
      name: 'Thali',
      prices: { pricePaise: 10_000, parcelPaise: 11_000, deliveryPaise: null },
    });
    await place.addItem({ name: 'Here only', channels: ['dine_in'] });
    await place.addItem({ name: 'Away only', channels: ['parcel'] });
    await place.addItem({ name: 'Delivery only', channels: ['delivery'] });
    const gone = await place.addItem({ name: 'Run out', prices: rupees(5000) });
    await place.menu.mark(gone, true);
    const late = await place.addItem({ name: 'Evening snack' });
    // The clock in these tests stands at noon.
    await place.menu.add('/timed-menus', {
      name: 'Evenings',
      fromMinute: 16 * 60,
      toMinute: 19 * 60,
      days: [0, 1, 2, 3, 4, 5, 6],
      itemIds: [late],
    });
    const shown = items(await menuAt(place.code));
    expect(shown.map((i) => [i.name, i.price, i.parcel, i.soldOut])).toEqual([
      ['Thali', 10_000, 11_000, false],
      ['Here only', 10_000, null, false],
      ['Away only', null, 10_000, false],
      ['Run out', 5000, 5000, true],
    ]);
  });

  test('a photo is given only while it is on an item, and only to its own restaurant', async () => {
    const place = await withCode();
    const other = await withCode();
    const photo = async (): Promise<string> =>
      (await place.menu.ok('POST', '/photos', new Blob([testJpeg], { type: 'image/jpeg' }))).id;
    const used = await photo();
    const itemId = await place.addItem({ photoId: used });
    const status = async (code: string, id: string) =>
      (await open(`${code}/docks/menu/photos/${id}`)).status;
    expect(await status(place.code, used)).toBe(200);
    expect(await status(other.code, used)).toBe(404);
    expect(await status(place.code, 'not-an-id')).toBe(404);
    expect(await status(place.code, await photo())).toBe(404);
    await place.menu.ok('POST', `/items/${itemId}/archive`, { version: 1 });
    expect(await status(place.code, used)).toBe(404);
  });

  test('switched off, it opens nothing', async () => {
    const place = await withCode();
    await world.setSwitch(place.tenantId, { approved: true, enabled: false });
    expect((await open(`${place.code}/docks/menu`)).status).toBe(403);
    expect((await place.menu.call('POST', '/public-code', {})).status).toBe(403);
  });

  test('only an owner or manager gets or replaces the code, and the old one stops', async () => {
    const place = await withCode();
    const waiter = place.as(await place.till('waiter'));
    expect((await waiter.call('POST', '/public-code', {})).status).toBe(403);
    expect((await waiter.call('POST', '/public-code/replace', { codeId: place.id })).status).toBe(
      403,
    );
    const next = await place.menu.ok('POST', '/public-code/replace', { codeId: place.id });
    expect(next.code).not.toBe(place.code);
    expect((await open(`${place.code}/docks/menu`)).status).toBe(404);
    expect((await open(`${next.code}/docks/menu`)).status).toBe(200);
    // Sent again, it does not make the sheet just printed useless.
    expect(await place.menu.ok('POST', '/public-code/replace', { codeId: place.id })).toEqual(next);
  });
});
