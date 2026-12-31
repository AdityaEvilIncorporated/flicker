import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { sample } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { qrWorld } from './world';

/** QR ordering is not paid for (T-077): what a guest has open is finished, and nothing new begins. */
vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();

test('a guest who loads the page again finds the open order, and nobody sends a new one', async () => {
  const shop = await world.restaurant(['menu']);
  const place = await shop.createPlace('table', 'T4');
  const phone = await shop.phone().openVisit(place.code);
  const add = () =>
    phone.call('POST', '/cart/items', {
      item: {
        lineId: randomUUID(),
        itemId: sample.dosa,
        variantId: null,
        choices: [],
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    });
  const orderId = randomUUID();
  expect((await add()).status).toBe(201);
  expect((await phone.call('POST', '/cart/send', { orderId })).status).toBe(201);
  const page = () => shop.phone().readPublic(place.code);
  expect(await page()).toMatchObject({ status: 200, body: { readOnly: false, calls: true } });

  await withClient(world.cluster.url('postgres', 'control'), (c) =>
    c.query(
      `UPDATE tenant_docks SET trial_ends_at = now() WHERE dock_id = 'qr' AND tenant_id = $1`,
      [shop.tenantId],
    ),
  );
  // What the page asks for when it is loaded again.
  expect(await page()).toMatchObject({
    status: 200,
    body: { readOnly: true, calls: false, name: 'T4' },
  });
  expect((await phone.ok('GET', '/orders')).orders).toMatchObject([{ orderId }]);
  await phone.ok('GET', '/state');
  await phone.ok('GET', '/menu');

  expect((await add()).status).toBe(403);
  expect((await phone.call('POST', '/cart/send', { orderId: randomUUID() })).status).toBe(403);
  await phone.ok('POST', `/orders/${orderId}/withdraw`, {});

  // Switched off, the page is closed for everyone.
  await shop.switchDock('qr', 'off');
  expect((await page()).status).toBe(403);
});
