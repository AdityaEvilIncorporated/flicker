import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestRestaurants } from '../activity/testing';
import { mountExport } from '../export';
import {
  cleanNumber,
  gstinCheckDigit,
  isFssai,
  isGstin,
  looksLikeGstin,
  mountLegal,
  saveLegal,
} from './index';

vi.setConfig({ testTimeout: 20_000 });

/** Made up: the check digit is right, and it belongs to nobody. */
const GSTIN = '27ABCDE1234F1Z0';
const details = {
  legalName: 'Sample Foods',
  address: '1 Sample Road, Pune 411001',
  gstin: GSTIN as string | null,
  fssai: '10000000000001',
};

describe('the form of the numbers', () => {
  test('a GSTIN needs its own check digit', () => {
    // The example that GSTIN guides print.
    expect(gstinCheckDigit('27AAPFU0939F1ZV')).toBe('V');
    expect(isGstin(GSTIN)).toBe(true);
    for (const digit of '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      expect(isGstin(GSTIN.slice(0, 14) + digit)).toBe(false);
    }
  });

  test('one wrong character anywhere, or two swapped, is noticed', () => {
    const letters = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let at = 0; at < 15; at++) {
      for (const other of letters) {
        if (other === GSTIN[at]) continue;
        expect(isGstin(GSTIN.slice(0, at) + other + GSTIN.slice(at + 1))).toBe(false);
      }
    }
    expect(isGstin('27ABCDE1243F1Z0')).toBe(false);
  });

  test('there is no state 00, 39 or 96, even with the right check digit', () => {
    const inState = (state: string) => {
      const first14 = `${state}ABCDE1234F1Z`;
      return isGstin(first14 + gstinCheckDigit(first14));
    };
    expect(['01', '27', '38', '97'].map(inState)).toEqual([true, true, true, true]);
    expect(['00', '39', '96'].map(inState)).toEqual([false, false, false]);
  });

  test('of a restaurant’s own GSTIN only the length counts', () => {
    expect(looksLikeGstin('27ABCDE1234F1Z1')).toBe(true);
    for (const bad of ['', '27ABCDE1234F1Z', '27ABCDE1234F1Z11', '27ABCDE1234F1-1']) {
      expect(looksLikeGstin(bad)).toBe(false);
    }
  });

  test('an FSSAI number has 14 digits', () => {
    expect(isFssai('10000000000001')).toBe(true);
    for (const bad of ['1000000000001', '100000000000011', '1000000000000A']) {
      expect(isFssai(bad)).toBe(false);
    }
    expect(cleanNumber(' 100-0000 0000\u00A0001 ')).toBe('10000000000001');
    expect(cleanNumber('27abcde1234f1z0')).toBe(GSTIN);
  });
});

describe('the restaurant’s own details', () => {
  const cluster = testDatabases();
  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    mountLegal(world.app, world);
    mountExport(world.app, world);
  });
  afterAll(() => world.close());

  type Who = Awaited<ReturnType<typeof world.restaurant>>['owner'];
  const get = async (who: Who) => (await who.send('GET', '/api/legal')).json();
  const put = (who: Who, body: object, id?: string) => who.send('PUT', '/api/legal', body, id);
  const rows = (database: 'control' | 'data', sql: string, tenantId: string) =>
    withClient(
      cluster.url('postgres', database),
      async (c) => (await c.query(sql, [tenantId])).rows,
    );
  const versions = (tenantId: string) =>
    rows('control', 'SELECT id FROM tenant_legal WHERE tenant_id = $1', tenantId);
  const log = (tenantId: string) =>
    rows(
      'data',
      `SELECT action, details, record_id FROM activity_log
        WHERE tenant_id = $1 AND action LIKE 'legal.%' ORDER BY at`,
      tenantId,
    );

  test('are empty, then what the owner saved, and each change is kept and logged', async () => {
    const { owner, tenantId } = await world.restaurant();
    expect(await get(owner)).toEqual({ legal: null });
    const id = randomUUID();
    const res = await put(
      owner,
      { ...details, address: ' 1 Sample Road,\r\nPune 411001 ', gstin: '27 abcde1234f 1z0' },
      id,
    );
    expect([res.status, await res.json()]).toEqual([200, { legal: details }]);
    const next = { ...details, gstin: null };
    expect((await put(owner, next)).status).toBe(200);
    expect(await get(owner)).toEqual({ legal: next });
    expect(await versions(tenantId)).toHaveLength(2);

    const entries = await log(tenantId);
    expect(entries.map((e) => e.action)).toEqual([
      'legal.change_asked',
      'legal.changed',
      'legal.change_asked',
      'legal.changed',
    ]);
    expect(entries[1]).toMatchObject({
      record_id: id,
      details: { fields: ['name', 'address', 'gstin', 'fssai'] },
    });
    expect(entries[3]?.details).toEqual({ fields: ['gstin'] });
    // An entry can never be removed, so it does not say what the details are.
    expect(JSON.stringify(entries)).not.toMatch(/Sample|ABCDE|10000000000001/);

    // A repeat of the first request, however late, does not bring the old details back.
    expect(await (await put(owner, details, id)).json()).toEqual({ legal: next });
    // The same details again are no change.
    const before = (await log(tenantId)).length;
    await put(owner, next);
    expect(await versions(tenantId)).toHaveLength(2);
    expect(await log(tenantId)).toHaveLength(before);
  });

  test('are in the owner’s download, every version of their own and none of another’s', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    await put(a.owner, { ...details, legalName: 'First Name' });
    await put(a.owner, { ...details, legalName: 'Second Name' });
    await put(b.owner, { ...details, legalName: 'Theirs' });
    const zip = await (await a.owner.send('POST', '/api/export')).arrayBuffer();
    const csv = strFromU8(unzipSync(new Uint8Array(zip))['tenant_legal.csv'] ?? new Uint8Array());
    expect(csv).toMatch(/First Name[^]*Second Name/);
    expect(csv).toContain(GSTIN);
    expect(csv).not.toContain('Theirs');
  });

  test('two saves at the same moment both stay, one after the other', async () => {
    const { tenantId } = await world.restaurant();
    const save = (legalName: string) =>
      world.databases.control.withTenant({ tenantId }, (tx) =>
        saveLegal(tx, tenantId, randomUUID(), { ...details, legalName }),
      );
    await Promise.all([save('One'), save('Two'), save('One and only')]);
    expect(await versions(tenantId)).toHaveLength(3);
  });

  test('are refused when something is missing or has the wrong form', async () => {
    const { owner, tenantId } = await world.restaurant();
    for (const wrong of [
      { legalName: ' ' },
      { legalName: 'Sample \u202Esdoof' },
      { legalName: 'x'.repeat(201) },
      { address: '--' },
      { address: 'a\u0000b' },
      { address: `${'a\n'.repeat(199)}a` },
      { gstin: '27ABCDE1234F1Z' },
      { gstin: undefined },
      { fssai: '123' },
      { fssai: undefined },
      { tenantId: randomUUID() },
    ]) {
      const res = await put(owner, { ...details, ...wrong });
      expect([wrong, res.status]).toEqual([wrong, 400]);
    }
    expect(await versions(tenantId)).toEqual([]);
  });

  test('may leave both numbers empty', async () => {
    const { owner, tenantId } = await world.restaurant();
    for (const none of [null, '', ' - ']) {
      expect((await put(owner, { ...details, gstin: none, fssai: none })).status).toBe(200);
    }
    const saved = await versions(tenantId);
    expect(saved).toHaveLength(1);
    const res = await owner.send('GET', '/api/legal');
    expect(await res.json()).toMatchObject({ legal: { gstin: null, fssai: null } });
  });

  test('are only for the owner, also by PIN', async () => {
    const { owner, till, tenantId } = await world.restaurant();
    await put(owner, details);
    for (const role of ['manager', 'waiter'] as const) {
      const who = await till(role);
      expect((await who.send('GET', '/api/legal')).status).toBe(403);
      expect((await put(who, { ...details, legalName: 'Other' })).status).toBe(403);
    }
    const byPin = await till('owner');
    expect((await put(byPin, { ...details, legalName: 'By PIN' })).status).toBe(200);
    expect(await versions(tenantId)).toHaveLength(2);
    expect((await world.app.request('/api/legal')).status).toBe(401);
  });

  test('one restaurant never sees or changes another’s', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const id = randomUUID();
    await put(a.owner, { ...details, legalName: 'Mine' }, id);
    expect(await get(b.owner)).toEqual({ legal: null });
    // Even with the id of the other's request.
    await put(b.owner, { ...details, legalName: 'Theirs' }, id);
    expect(await get(a.owner)).toMatchObject({ legal: { legalName: 'Mine' } });
    expect(await get(b.owner)).toMatchObject({ legal: { legalName: 'Theirs' } });
  });
});
