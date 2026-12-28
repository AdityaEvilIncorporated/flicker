import { randomBytes } from 'node:crypto';
import { encode } from 'uqr';
import { describe, expect, test } from 'vitest';
import { deflateSync } from 'fflate';
import { decodeQR } from 'qr/decode.js';
import { inflateWithin } from '../offline/client/inflate';
import { fromBase45, toBase45 } from './base45';
import { createCollector, MAX_CODES, toCodes } from './codes';
import { readRequest, requestCodes } from './request';

const codesFor = async (bytes: Uint8Array) => {
  const codes = await toCodes('sealed', bytes);
  if (codes === undefined) throw new Error('Too many');
  return codes;
};

test('base 45, with the examples of RFC 9285', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(toBase45(bytes('AB'))).toBe('BB8');
  expect(toBase45(bytes('Hello!!'))).toBe('%69 VD92EX0');
  expect(toBase45(bytes('base-45'))).toBe('UJCLQE7W581');
  expect(fromBase45('QED8WEX0')).toEqual(bytes('ietf!'));
  for (const wrong of ['A', 'GGW', ':::', '::', 'a00', 'BB8B']) {
    expect(fromBase45(wrong), wrong).toBeUndefined();
  }
  for (let size = 0; size < 40; size++) {
    const some = Uint8Array.from(randomBytes(size));
    expect(fromBase45(toBase45(some))).toEqual(some);
  }
});

describe('several codes', () => {
  test('any size comes back whole, in any order, with repeats', async () => {
    for (const size of [1, 299, 300, 301, 602, 5_001, MAX_CODES * 300]) {
      const bytes = Uint8Array.from(randomBytes(size));
      const codes = await codesFor(bytes);
      expect(codes).toHaveLength(Math.ceil(size / 300));
      const add = createCollector();
      const shown = [...codes].reverse();
      for (const code of shown.slice(0, -1)) {
        await add(code);
        expect(await add(code)).toMatchObject({ state: 'part', of: codes.length });
      }
      const last = await add(shown.at(-1) ?? '');
      expect(last).toEqual({ state: 'done', scanned: { content: 'sealed', bytes } });
    }
    expect(await toCodes('sealed', new Uint8Array(MAX_CODES * 300 + 1))).toBeUndefined();
  });

  test('says which ones are there', async () => {
    const codes = await codesFor(Uint8Array.from(randomBytes(1000)));
    const add = createCollector();
    await add(codes[2] ?? '');
    expect(await add(codes[0] ?? '')).toEqual({ state: 'part', have: [1, 3], of: 4 });
  });

  test('two phones shown in turn are kept apart', async () => {
    const [a1 = '', a2 = ''] = await codesFor(Uint8Array.from(randomBytes(500)));
    const [b1 = '', b2 = ''] = await codesFor(Uint8Array.from(randomBytes(500)));
    const add = createCollector();
    await add(a1);
    expect(await add(b2)).toMatchObject({ state: 'part', have: [2] });
    expect(await add(a2)).toMatchObject({ state: 'done' });
    expect(await add(b1)).toMatchObject({ state: 'done' });
  });

  test('a wrong part breaks the set, and a new try works', async () => {
    const [one = '', two = ''] = await codesFor(Uint8Array.from(randomBytes(500)));
    const wrong = one.slice(0, -3) + (one.endsWith('000') ? '111' : '000');
    const add = createCollector();
    await add(wrong);
    expect(await add(two)).toEqual({ state: 'broken' });
    await add(one);
    expect(await add(two)).toMatchObject({ state: 'done' });
  });

  test('other codes are other codes', async () => {
    const add = createCollector();
    const [code = ''] = await codesFor(Uint8Array.from([1, 2, 3]));
    for (const text of [
      '',
      'upi://pay?pa=shop@example&am=10',
      'https://order.example.com/t/abc',
      code.toLowerCase(),
      code.replace(':1/1:', ':2/1:'),
      code.replace(':1/1:', ':0/1:'),
      code.replace(':1/1:', ':1/99:'),
      code.replace('FQ1', 'FQ2'),
    ]) {
      expect(await add(text), text).toEqual({ state: 'other' });
    }
  });

  test('the largest code is one that our own reader reads', async () => {
    const [code = ''] = await codesFor(Uint8Array.from(randomBytes(300)));
    const { size, data } = encode(code, { ecc: 'M', border: 4 });
    expect(size - 8).toBeLessThanOrEqual(69);
    const scale = 6;
    const width = size * scale;
    const pixels = new Uint8Array(width * width * 4).fill(255);
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        if (data[Math.floor(y / scale)]?.[Math.floor(x / scale)] === true) {
          pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
        }
      }
    }
    expect(decodeQR({ width, height: width, data: pixels })).toBe(code);
  });
});

describe("a diner's code", () => {
  const id = '6f1c2f0a-1d9b-4a55-9b7e-0f4a3c2b1d00';

  test('comes back as it was, and only in the right shape', async () => {
    const request = { id, kind: 'qr.order.request', body: { lines: [{ itemId: 'x', count: 2 }] } };
    const add = createCollector();
    let step;
    for (const code of await requestCodes({ ...request, id: id.toUpperCase() })) {
      step = await add(code);
    }
    if (step?.state !== 'done') throw new Error('Not read');
    expect(step.scanned.content).toBe('request');
    expect(readRequest(step.scanned.bytes)).toEqual(request);

    const packed = (value: unknown) => deflateSync(new TextEncoder().encode(JSON.stringify(value)));
    for (const wrong of [null, {}, [], ['1', 'a', {}], [id, 5, {}]]) {
      expect(readRequest(packed(wrong))).toBeUndefined();
    }
    expect(readRequest(Uint8Array.from(randomBytes(100)))).toBeUndefined();
    await expect(requestCodes({ ...request, body: 'x'.repeat(20_001) })).rejects.toThrow();
  });

  test('that grows when it is opened is stopped early', () => {
    const bomb = deflateSync(new Uint8Array(12_000_000));
    expect(bomb.length).toBeLessThan(MAX_CODES * 300);
    expect(readRequest(bomb)).toBeUndefined();
    expect(() => inflateWithin(bomb, 20_000)).toThrow('Too large');
    const whole = deflateSync(Uint8Array.from(randomBytes(5000)));
    expect(inflateWithin(whole, 5000)).toHaveLength(5000);
    expect(() => inflateWithin(whole.subarray(0, 4000), 5000)).toThrow();
  });
});
