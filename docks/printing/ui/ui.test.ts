import { afterEach, expect, test, vi } from 'vitest';
import { offlinePrinted } from '../offline-bodies';
import { readLogo } from '../slips';
import { sendBluetooth } from './bluetooth';
import { parseLinks, type Link } from './links';
import { fromBase64, logoSize, toBase64, toPbm } from './logo';
import { fits, jobTitle } from './model';
import { kinds } from './records';
import { checkUsb, pickUsb, sendUsb, type UsbDevice } from './usb';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const LINK: Link = { reach: 'usb', usb: { vendorId: 1, productId: 2, serial: 'S' } };

/** A pretend printer. `says` are its answers to DLE EOT by number. */
function plugIn({
  says = {},
  fail = {},
}: {
  says?: Record<number, number>;
  fail?: { claim?: boolean; send?: boolean };
} = {}) {
  const got: number[] = [];
  let asked = 0;
  let isOpen = false;
  const device: UsbDevice = {
    ...{ vendorId: 1, productId: 2, serialNumber: 'S' },
    configuration: {
      interfaces: [
        {
          interfaceNumber: 0,
          alternates: [{ alternateSetting: 0, interfaceClass: 3, endpoints: [] }],
        },
        {
          interfaceNumber: 1,
          alternates: [
            {
              ...{ alternateSetting: 0, interfaceClass: 7 },
              endpoints: [
                { endpointNumber: 2, direction: 'out', type: 'bulk' },
                { endpointNumber: 1, direction: 'in', type: 'bulk' },
              ],
            },
          ],
        },
      ],
    },
    open: async () => void (isOpen = true),
    close: async () => void (isOpen = false),
    selectConfiguration: async () => undefined,
    selectAlternateInterface: async () => undefined,
    claimInterface: async (n) => {
      if (fail.claim || n !== 1) throw new Error('claimed');
    },
    async transferOut(endpoint, data) {
      expect([endpoint, isOpen]).toEqual([2, true]);
      if (data.length === 3 && data[0] === 0x10 && data[1] === 0x04) asked = data[2] ?? 0;
      else if (fail.send) throw new Error('gone');
      else got.push(...data);
      return { status: 'ok' };
    },
    transferIn: () => {
      const byte = says[asked];
      return byte === undefined
        ? new Promise(() => undefined)
        : Promise.resolve({ data: new DataView(Uint8Array.of(byte).buffer) });
    },
  };
  vi.stubGlobal('navigator', {
    usb: { getDevices: async () => [device], requestDevice: async () => device },
  });
  return { got, isOpen: () => isOpen };
}

test('a slip reaches a USB printer whole, whether or not the printer says how it is', async () => {
  const slip = Uint8Array.from({ length: 10_000 }, (_, i) => i % 251);
  for (const says of [{}, { 4: 0x12, 2: 0x12 }]) {
    const printer = plugIn({ says });
    expect(await pickUsb()).toEqual(LINK);
    expect(await sendUsb(LINK, slip)).toBe('printed');
    expect(printer.got).toEqual([...slip]);
    expect(printer.isOpen()).toBe(false);
  }
});

test('trouble is found before anything is sent, and only a broken-off slip may be on paper', async () => {
  const slip = Uint8Array.of(27, 64, 1);
  const cases = [
    [{ says: { 4: 0x72, 2: 0x12 } }, 'no_paper'],
    [{ says: { 4: 0x12, 2: 0x16 } }, 'cover_open'],
    [{ fail: { claim: true } }, 'refused'],
  ] as const;
  for (const [how, outcome] of cases) {
    const printer = plugIn(how);
    expect(await checkUsb(LINK)).toBe(outcome);
    expect(await sendUsb(LINK, slip)).toBe(outcome);
    expect(printer.got).toEqual([]);
    expect(printer.isOpen()).toBe(false);
  }
  plugIn({ says: { 4: 0x12, 2: 0x12 }, fail: { send: true } });
  expect(await checkUsb(LINK)).toBeUndefined();
  expect(await sendUsb(LINK, slip)).toBe('no_answer');
  const other: Link = { reach: 'usb', usb: { vendorId: 9, productId: 9, serial: '' } };
  expect(await sendUsb(other, slip)).toBe('not_reached');
});

test('a Bluetooth printer gets the slip in small parts', async () => {
  const got: Uint8Array[] = [];
  const way = {
    properties: { write: false, writeWithoutResponse: true },
    writeValueWithoutResponse: async (part: Uint8Array) => void got.push(part),
  };
  const services = [{ uuid: 'x', getCharacteristics: async () => [way] }];
  const connect = async () => ({ getPrimaryServices: async () => services });
  vi.stubGlobal('navigator', {
    bluetooth: { getDevices: async () => [{ id: 'B', gatt: { connected: false, connect } }] },
  });
  const slip = Uint8Array.from({ length: 250 }, (_, i) => i);
  expect(await sendBluetooth({ reach: 'bluetooth', bluetoothId: 'B' }, slip)).toBe('printed');
  expect(got.map((p) => p.length)).toEqual([100, 100, 50]);
  expect(got.flatMap((p) => [...p])).toEqual([...slip]);
  expect(await sendBluetooth({ reach: 'bluetooth', bluetoothId: 'C' }, slip)).toBe('not_reached');
});

test('a picture becomes a logo that the server takes', () => {
  expect(logoSize(1000, 500)).toEqual({ width: 384, height: 192 });
  expect(logoSize(100, 1000)).toEqual({ width: 24, height: 240 });
  expect(logoSize(3, 1)).toEqual({ width: 8, height: 1 });
  // Black, white, see-through black, then five white dots.
  const dots = new Uint8ClampedArray(8 * 4).fill(255);
  dots.set([0, 0, 0, 255], 0);
  dots.set([0, 0, 0, 0], 8);
  const logo = readLogo(fromBase64(toBase64(toPbm(dots, 8, 1))));
  expect(logo).toMatchObject({ width: 8, height: 1 });
  expect([...(logo?.rows ?? [])]).toEqual([0b1000_0000]);
});

test('a slip goes to a printer that is for it', () => {
  const printer = { id: 'P', purpose: 'bills' } as const;
  expect(fits({ kind: 'bill', forPrinterId: null }, printer)).toBe(true);
  expect(fits({ kind: 'kitchen', forPrinterId: null }, printer)).toBe(false);
  expect(fits({ kind: 'kitchen', forPrinterId: null }, { id: 'P', purpose: 'both' })).toBe(true);
  expect(fits({ kind: 'test', forPrinterId: 'P' }, printer)).toBe(true);
  expect(fits({ kind: 'bill', forPrinterId: 'Q' }, printer)).toBe(false);
  expect(jobTitle({ kind: 'kitchen', label: 'T4', copy: true })).toBe('Kitchen slip, T4 (copy)');
});

test('what this browser remembers of its printers may be broken', () => {
  for (const text of ['', 'null', '3', '{']) expect(parseLinks(text)).toEqual({});
});

test('both kinds of record have words', () => {
  const id = crypto.randomUUID();
  const body = offlinePrinted.parse({ thingId: id, takeId: id, printerId: id });
  expect(kinds.map((k) => k.view(body).title)).toEqual(['Bill printed', 'Kitchen slip printed']);
});
