import { generateKeyPairSync, verify } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { createGoogleWallet } from '../api/wallet/google';
import { passOf } from '../api/wallet/passes';
import { logoPicture, stampsPicture } from '../api/wallet/picture';

// Made here and used nowhere else.
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const email = 'wallet@example.iam.gserviceaccount.com';
const key = Buffer.from(
  JSON.stringify({
    client_email: email,
    private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }),
).toString('base64');
const ISSUER = '3388000000012345678';
const ORIGIN = 'https://order.example.test';

/** Opens a signed text, and fails when our key did not sign it. */
function open(jwt: string) {
  const [head = '', body = '', signature = ''] = jwt.split('.');
  const signed = Buffer.from(`${head}.${body}`);
  expect(verify('RSA-SHA256', signed, pair.publicKey, Buffer.from(signature, 'base64url'))).toBe(
    true,
  );
  return JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
}

/** Google, as far as we use it. `answers` are the next ones it gives, in place of its own. */
function google(answers: number[] = []) {
  const made = new Map<string, object>();
  const asked: string[] = [];
  /** Everything that was in a request. */
  const told: string[] = [];
  let signIns = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      signIns += 1;
      const claims = open(new URLSearchParams(init.body as URLSearchParams).get('assertion') ?? '');
      expect(claims).toMatchObject({ iss: email, aud: url });
      return Response.json({ access_token: `t${signIns}`, expires_in: 3600 });
    }
    const path = url.replace('https://walletobjects.googleapis.com/walletobjects/v1/', '');
    asked.push(`${init.method} ${path}`);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer t${signIns}`);
    const body = JSON.parse((init.body as string | undefined) ?? '{}') as { id?: string };
    told.push(...(init.body === undefined ? [] : [init.body as string]));
    const next = answers.shift();
    if (next !== undefined) return Response.json({ error: 'secret words' }, { status: next });
    const at = init.method === 'POST' ? `${path}/${body.id}` : path;
    if (init.method !== 'POST' && !made.has(at)) return new Response(null, { status: 404 });
    made.set(at, { ...made.get(at), ...body });
    return Response.json({});
  }) as typeof globalThis.fetch;
  return { fetch, made, asked, told, signIns: () => signIns };
}
const walletOf = (fetch: typeof globalThis.fetch, now?: () => number) =>
  createGoogleWallet({ issuerId: ISSUER, key, origin: ORIGIN, fetch, ...(now ? { now } : {}) });

describe('Google', () => {
  test('a pass is made once, then changed, with one sign-in', async () => {
    const there = google();
    const wallet = walletOf(there.fetch);
    await wallet.put('loyaltyObject', `${ISSUER}.a`, { state: 'ACTIVE' });
    await wallet.put('loyaltyObject', `${ISSUER}.a`, { state: 'INACTIVE' });
    expect(there.asked).toEqual([
      `PATCH loyaltyObject/${ISSUER}.a`,
      'POST loyaltyObject',
      `PATCH loyaltyObject/${ISSUER}.a`,
    ]);
    expect([...there.made.values()]).toEqual([{ id: `${ISSUER}.a`, state: 'INACTIVE' }]);
    expect(there.signIns()).toBe(1);
  });

  test('made by another request meanwhile, it is changed', async () => {
    const there = google([404, 409, 200]);
    await walletOf(there.fetch).put('loyaltyClass', `${ISSUER}.r`, {});
    expect(there.asked.map((a) => a.split(' ')[0])).toEqual(['PATCH', 'POST', 'PATCH']);
  });

  test('of a card that nobody added, Google is told only the id', async () => {
    const there = google();
    const wallet = walletOf(there.fetch);
    expect(await wallet.change('loyaltyObject', `${ISSUER}.a`, { state: 'ACTIVE' })).toBe(false);
    expect(there.asked).toEqual([`GET loyaltyObject/${ISSUER}.a`]);
    expect(there.told).toEqual([]);
    await wallet.put('loyaltyObject', `${ISSUER}.a`, {});
    expect(await wallet.change('loyaltyObject', `${ISSUER}.a`, { state: 'ACTIVE' })).toBe(true);
    expect(there.asked.slice(-2).map((a) => a.split(' ')[0])).toEqual(['GET', 'PATCH']);
  });

  test('an error names the request and nothing of what was said', async () => {
    const failed = walletOf(google([500]).fetch).change('loyaltyObject', `${ISSUER}.a`, {});
    await expect(failed).rejects.toThrow(/^Google Wallet GET loyaltyObject: 500$/);
  });

  test('it signs in again when its time is over, or Google says so', async () => {
    let now = Date.now();
    const there = google();
    const wallet = walletOf(there.fetch, () => now);
    await wallet.change('loyaltyObject', 'a', {});
    now += 3600_000;
    await wallet.change('loyaltyObject', 'a', {});
    expect(there.signIns()).toBe(2);
    const refused = google([401]);
    const other = walletOf(refused.fetch);
    await expect(other.change('loyaltyObject', 'a', {})).rejects.toThrow('401');
    await other.change('loyaltyObject', 'a', {});
    expect(refused.signIns()).toBe(2);
  });

  test('the link is signed, names only the pass, and is short enough for a browser', () => {
    const link = walletOf(google().fetch).link(`${ISSUER}.c`, `${ISSUER}.r`);
    expect(link).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);
    expect(link.length).toBeLessThan(1_800);
    expect(open(link.split('/').at(-1) ?? '')).toMatchObject({
      iss: email,
      aud: 'google',
      typ: 'savetowallet',
      origins: [ORIGIN],
      payload: { loyaltyObjects: [{ id: `${ISSUER}.c`, classId: `${ISSUER}.r` }] },
    });
  });

  test('a wrong key stops the start, and is not quoted', () => {
    const make = (wrong: string) => () =>
      createGoogleWallet({ issuerId: ISSUER, key: wrong, origin: ORIGIN });
    expect(make('bm8ga2V5')).toThrow(/^The Google Wallet key is not/);
    expect(make('')).toThrow(/^The Google Wallet key is not/);
  });
});

describe('what a pass shows', () => {
  const where = { pictures: `${ORIGIN}/w`, page: `${ORIGIN}/#/card` };
  const card = {
    active: true,
    stamps: 4,
    stampsNeeded: 8,
    reward: 'A free filter coffee',
    theme: 'leaf' as const,
    minSpendPaise: null,
    rewards: [] as { words: string; lastDay: string | null }[],
  };

  test('the stamps, their picture and the reward', () => {
    expect(passOf(card, where)).toMatchObject({
      loyaltyPoints: { balance: { string: '4/8' } },
      heroImage: { sourceUri: { uri: `${ORIGIN}/w/leaf-8-4.png` } },
      barcode: { value: where.page },
      textModulesData: [{ header: 'For a full card', body: 'A free filter coffee' }],
    });
    // Fewer stamps are asked for than lie there.
    expect(passOf({ ...card, stampsNeeded: 3 }, where).loyaltyPoints.balance.string).toBe('3/3');
  });

  test('at most three rewards are named', () => {
    const rewards = ['Tea', 'Cake', 'Rice', 'Soup'].map((words) => ({ words, lastDay: null }));
    expect(passOf({ ...card, rewards }, where).textModulesData[0]).toMatchObject({
      header: 'Ready for you',
      body: 'Tea\nCake\nRice\nand 1 more',
    });
  });
});

describe('the pictures', () => {
  /** How much ink is on it, from 0 to 1. */
  function inkOf(png: Buffer) {
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const at = png.indexOf('IDAT');
    const points = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
    expect(points.length).toBe((width + 1) * height);
    return points.reduce((sum, n) => sum + n, 0) / (63 * width * height);
  }

  test('each stamp puts more ink on the card, for every size of card', () => {
    for (const needed of [2, 7, 20, 50]) {
      const [none, one, all] = [0, 1, needed].map((n) => inkOf(stampsPicture('spice', needed, n)));
      expect(one).toBeGreaterThan(none ?? 1);
      expect(all).toBeGreaterThan(one ?? 1);
    }
  });

  test('the logo leaves its corners free, because Google cuts a circle', () => {
    const ink = inkOf(logoPicture('night'));
    expect(ink).toBeGreaterThan(0.15);
    expect(ink).toBeLessThan(0.45);
  });
});
