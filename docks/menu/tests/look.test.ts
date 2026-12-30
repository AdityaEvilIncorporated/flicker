import { describe, expect, test, vi } from 'vitest';
import { PLAIN_LOOK } from '../client/look';
import type { PublicMenu } from '../client/public-menu';
import { testJpeg } from './jpeg';
import { menuWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();

const open = async (path: string) => world.get().app.request(`/api/public/${path}`);

async function withCode() {
  const place = await world.restaurant();
  const { code } = (await place.menu.ok('POST', '/public-code', {})) as { code: string };
  const upload = async () => {
    const file = new Blob([testJpeg], { type: 'image/jpeg' });
    return ((await place.menu.ok('POST', '/photos', file)) as { id: string }).id;
  };
  return { ...place, code, upload };
}
const photoCount = async (tenantId: string) =>
  (await world.superuser('SELECT id FROM dk_menu_photos WHERE tenant_id = $1', [tenantId])).length;

describe('the look of the pages diners see', () => {
  test('is as before until it is saved, then the public menu shows it', async () => {
    const place = await withCode();
    const before = (await (await open(`${place.code}/docks/menu`)).json()) as PublicMenu;
    expect(before.look).toEqual(PLAIN_LOOK);
    const logoId = await place.upload();
    const coverId = await place.upload();
    const chosen = { theme: 'warm', showPhotos: true, logoId, coverId };
    await place.menu.ok('PUT', '/look', { ...chosen, version: 0 });
    expect(await place.menu.ok('GET', '/look')).toEqual({ ...chosen, version: 1 });
    const menu = (await (await open(`${place.code}/docks/menu`)).json()) as PublicMenu;
    expect(menu.look).toEqual(chosen);
    expect(await (await open(`${place.code}/docks/menu/look`)).json()).toEqual(chosen);
    for (const id of [logoId, coverId]) {
      expect((await open(`${place.code}/docks/menu/photos/${id}`)).status).toBe(200);
    }
  });

  test('a picture that is replaced or removed goes', async () => {
    const place = await withCode();
    const logoId = await place.upload();
    const look = { theme: 'plain', showPhotos: true, coverId: null };
    await place.menu.ok('PUT', '/look', { ...look, logoId, version: 0 });
    const next = await place.upload();
    await place.menu.ok('PUT', '/look', { ...look, logoId: next, version: 1 });
    expect(await photoCount(place.tenantId)).toBe(1);
    expect((await open(`${place.code}/docks/menu/photos/${logoId}`)).status).toBe(404);
    await place.menu.ok('PUT', '/look', { ...look, logoId: null, version: 2 });
    expect(await photoCount(place.tenantId)).toBe(0);
  });

  test('with dish photos off, diners get the logo and no dish photo', async () => {
    const place = await withCode();
    const logoId = await place.upload();
    const photoId = await place.upload();
    await place.addItem({ name: 'Idli', photoId });
    expect((await open(`${place.code}/docks/menu/photos/${photoId}`)).status).toBe(200);
    const off = { theme: 'dark', showPhotos: false, logoId, coverId: null };
    await place.menu.ok('PUT', '/look', { ...off, version: 0 });
    const menu = (await (await open(`${place.code}/docks/menu`)).json()) as PublicMenu;
    expect(menu.categories.flatMap((c) => c.items.map((i) => i.photo))).toEqual([null]);
    expect((await open(`${place.code}/docks/menu/photos/${photoId}`)).status).toBe(404);
    expect((await open(`${place.code}/docks/menu/photos/${logoId}`)).status).toBe(200);
  });

  test('a save from an old screen is refused', async () => {
    const place = await withCode();
    const look = { ...PLAIN_LOOK, version: 0 };
    await place.menu.ok('PUT', '/look', look);
    const late = await place.menu.call('PUT', '/look', look);
    expect([late.status, late.body.refusal.reason]).toEqual([409, 'changed_by_someone']);
  });

  test('the owner and a manager may change it, a waiter may not', async () => {
    const place = await withCode();
    const manager = place.as(await place.till('manager'));
    await manager.ok('PUT', '/look', { ...PLAIN_LOOK, theme: 'warm', version: 0 });
    const waiter = place.as(await place.till('waiter'));
    const refused = await waiter.call('PUT', '/look', { ...PLAIN_LOOK, version: 1 });
    expect(refused.status).toBe(403);
    expect((await waiter.call('GET', '/look')).status).toBe(403);
    expect((await manager.ok('GET', '/look')).theme).toBe('warm');
  });

  test('another restaurant cannot use the pictures or see the change', async () => {
    const one = await withCode();
    const two = await withCode();
    const theirs = await one.upload();
    const refused = await two.menu.call('PUT', '/look', {
      ...PLAIN_LOOK,
      logoId: theirs,
      version: 0,
    });
    expect([refused.status, refused.body.refusal.reason]).toEqual([409, 'no_photo']);
    await one.menu.ok('PUT', '/look', { ...PLAIN_LOOK, theme: 'dark', logoId: theirs, version: 0 });
    expect(await two.menu.ok('GET', '/look')).toEqual({ ...PLAIN_LOOK, version: 0 });
    expect((await open(`${two.code}/docks/menu/photos/${theirs}`)).status).toBe(404);
  });
});
