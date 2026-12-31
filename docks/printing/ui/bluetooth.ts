import type { Link } from './links';
import { within, type Outcome, type Trouble } from './outcome';

/** The part of Web Bluetooth that a printer needs. TypeScript does not know it. */
interface Characteristic {
  readonly properties: { readonly write: boolean; readonly writeWithoutResponse: boolean };
  writeValueWithResponse(data: Uint8Array): Promise<void>;
  writeValueWithoutResponse(data: Uint8Array): Promise<void>;
}
interface BluetoothDevice {
  readonly id: string;
  readonly gatt?: {
    readonly connected: boolean;
    connect(): Promise<{
      getPrimaryServices(): Promise<
        { getCharacteristics(): Promise<Characteristic[]>; readonly uuid: string }[]
      >;
    }>;
  };
}
interface Bluetooth {
  requestDevice(options: {
    acceptAllDevices: true;
    optionalServices: readonly string[];
  }): Promise<BluetoothDevice>;
  /** Not in every browser. Without it a printer is chosen again after the app was closed. */
  getDevices?(): Promise<BluetoothDevice[]>;
}

/** What small receipt printers offer to write to. A browser reaches only services that are named here. */
const SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
];
const CONNECT_MS = 12_000;
const WRITE_MS = 5_000;
/** Small enough for every connection. */
const CHUNK = 100;

export const bluetoothOf = () => (navigator as { bluetooth?: Bluetooth }).bluetooth;

const known = new Map<string, BluetoothDevice>();

/** The browser shows its own list. Only from a tap. Undefined when the person chose nothing. */
export async function pickBluetooth(): Promise<Link | undefined> {
  try {
    const found = await bluetoothOf()?.requestDevice({
      acceptAllDevices: true,
      optionalServices: SERVICES,
    });
    if (!found) return undefined;
    known.set(found.id, found);
    return { reach: 'bluetooth', bluetoothId: found.id };
  } catch {
    return undefined;
  }
}

async function find({ bluetoothId = '' }: Link): Promise<BluetoothDevice | undefined> {
  if (!known.has(bluetoothId)) {
    const all = (await bluetoothOf()?.getDevices?.()) ?? [];
    for (const device of all) known.set(device.id, device);
  }
  return known.get(bluetoothId);
}

/** False when the person has to choose the printer again. */
export const knowsBluetooth = async (link: Link): Promise<boolean> =>
  (await find(link).catch(() => undefined)) !== undefined;

async function open(link: Link): Promise<Characteristic | Trouble> {
  const device = await find(link).catch(() => undefined);
  if (!device?.gatt) return 'not_reached';
  try {
    const server = await within(CONNECT_MS, device.gatt.connect());
    const services = await within(CONNECT_MS, server.getPrimaryServices());
    services.sort((a, b) => SERVICES.indexOf(a.uuid) - SERVICES.indexOf(b.uuid));
    for (const service of services) {
      const all = await within(CONNECT_MS, service.getCharacteristics());
      const way = all.find((c) => c.properties.write || c.properties.writeWithoutResponse);
      if (way) return way;
    }
    return 'refused';
  } catch {
    return 'not_reached';
  }
}

export async function checkBluetooth(link: Link): Promise<Trouble | undefined> {
  const way = await open(link);
  return typeof way === 'string' ? way : undefined;
}

export async function sendBluetooth(link: Link, bytes: Uint8Array): Promise<Outcome> {
  const way = await open(link);
  if (typeof way === 'string') return way;
  try {
    for (let at = 0; at < bytes.length; at += CHUNK) {
      const part = bytes.slice(at, at + CHUNK);
      await within(
        WRITE_MS,
        way.properties.write
          ? way.writeValueWithResponse(part)
          : way.writeValueWithoutResponse(part),
      );
    }
    return 'printed';
  } catch {
    return 'no_answer';
  }
}
