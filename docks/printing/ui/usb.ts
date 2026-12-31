import type { Link } from './links';
import { within, type Outcome, type Trouble } from './outcome';

/** The part of WebUSB that a printer needs. TypeScript does not know it. */
interface Endpoint {
  readonly endpointNumber: number;
  readonly direction: 'in' | 'out';
  readonly type: string;
}
interface Alternate {
  readonly alternateSetting: number;
  readonly interfaceClass: number;
  readonly endpoints: readonly Endpoint[];
}
export interface UsbDevice {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string | undefined;
  readonly configuration: {
    readonly interfaces: readonly {
      readonly interfaceNumber: number;
      readonly alternates: readonly Alternate[];
    }[];
  } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(number: number): Promise<void>;
  selectAlternateInterface(number: number, alternate: number): Promise<void>;
  transferOut(endpoint: number, data: Uint8Array): Promise<{ readonly status?: string }>;
  transferIn(endpoint: number, length: number): Promise<{ readonly data?: DataView | undefined }>;
}
interface Usb extends EventTarget {
  getDevices(): Promise<UsbDevice[]>;
  requestDevice(options: { filters: { classCode: number }[] }): Promise<UsbDevice>;
}

const PRINTER_CLASS = 7;
const OPEN_MS = 5_000;
const STATUS_MS = 700;
const SEND_MS = 10_000;
const CHUNK = 4_096;

export const usbOf = () => (navigator as { usb?: Usb }).usb;

/** The browser shows its own list. Only from a tap. Undefined when the person chose nothing. */
export async function pickUsb(): Promise<Link | undefined> {
  try {
    const found = await usbOf()?.requestDevice({ filters: [{ classCode: PRINTER_CLASS }] });
    if (!found) return undefined;
    const { vendorId, productId, serialNumber: serial = '' } = found;
    return { reach: 'usb', usb: { vendorId, productId, serial } };
  } catch {
    return undefined;
  }
}

async function find({ usb }: Link): Promise<UsbDevice | undefined> {
  const all = (await usbOf()?.getDevices()) ?? [];
  return all.find(
    (d) =>
      d.vendorId === usb?.vendorId &&
      d.productId === usb.productId &&
      (d.serialNumber ?? '') === usb.serial,
  );
}

/**
 * What the printer says of itself (DLE EOT), or undefined: many cheap ones say nothing, and then the
 * slip is simply sent. An answer has two bits that are always set and two that never are.
 */
async function troubleOf(device: UsbDevice, out: number, input: number | undefined) {
  if (input === undefined) return undefined;
  const ask = async (what: number): Promise<number | undefined> => {
    await within(STATUS_MS, device.transferOut(out, Uint8Array.of(0x10, 0x04, what)));
    const { data } = await within(STATUS_MS, device.transferIn(input, 64));
    const byte = data && data.byteLength > 0 ? data.getUint8(0) : undefined;
    return byte !== undefined && (byte & 0x93) === 0x12 ? byte : undefined;
  };
  try {
    const paper = await ask(4);
    if (paper === undefined) return undefined;
    if (paper & 0x60) return 'no_paper';
    const offline = (await ask(2)) ?? 0;
    if (offline & 0x04) return 'cover_open';
    return offline & 0x20 ? 'no_paper' : undefined;
  } catch {
    return undefined;
  }
}

/** Opens the printer, looks at its state, and does `work` with the way to it. */
async function withPrinter(
  link: Link,
  work: (send: (part: Uint8Array) => Promise<void>) => Promise<Outcome>,
): Promise<Outcome> {
  const device = await find(link).catch(() => undefined);
  if (!device) return 'not_reached';
  try {
    let way: { out: number; input: number | undefined } | undefined;
    try {
      await within(OPEN_MS, device.open());
      if (device.configuration === null) await within(OPEN_MS, device.selectConfiguration(1));
      for (const { interfaceNumber, alternates } of device.configuration?.interfaces ?? []) {
        for (const { interfaceClass, alternateSetting, endpoints } of alternates) {
          const bulk = (to: 'in' | 'out') =>
            endpoints.find((e) => e.type === 'bulk' && e.direction === to)?.endpointNumber;
          const out = bulk('out');
          if (way || interfaceClass !== PRINTER_CLASS || out === undefined) continue;
          await within(OPEN_MS, device.claimInterface(interfaceNumber));
          if (alternateSetting !== 0) {
            await within(
              OPEN_MS,
              device.selectAlternateInterface(interfaceNumber, alternateSetting),
            );
          }
          way = { out, input: bulk('in') };
        }
      }
    } catch {
      // Another program has it, which on Windows is Windows itself.
      return 'refused';
    }
    if (!way) return 'refused';
    const { out, input } = way;
    const trouble = await troubleOf(device, out, input);
    if (trouble) return trouble;
    return await work(async (part) => {
      const { status = 'ok' } = await within(SEND_MS, device.transferOut(out, part));
      if (status !== 'ok') throw new Error(status);
    });
  } finally {
    await within(OPEN_MS, device.close()).catch(() => undefined);
  }
}

/** Undefined when it can print now. */
export async function checkUsb(link: Link): Promise<Trouble | undefined> {
  const found = await withPrinter(link, async () => 'printed');
  return found === 'printed' ? undefined : (found as Trouble);
}

export const sendUsb = (link: Link, bytes: Uint8Array): Promise<Outcome> =>
  withPrinter(link, async (send) => {
    try {
      for (let at = 0; at < bytes.length; at += CHUNK) await send(bytes.slice(at, at + CHUNK));
      return 'printed';
    } catch {
      return 'no_answer';
    }
  });
