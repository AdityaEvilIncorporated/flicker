import { slipBytes, type Logo, type Slip } from '../slips';
import {
  bluetoothOf,
  checkBluetooth,
  knowsBluetooth,
  pickBluetooth,
  sendBluetooth,
} from './bluetooth';
import type { Link } from './links';
import type { Reach } from './model';
import type { Outcome, Trouble } from './outcome';
import { checkUsb, pickUsb, sendUsb, usbOf } from './usb';

/** Every way to a printer, behind one door. */

export const isWindows = () => /windows/i.test(navigator.userAgent);

/** What this browser can do. Safari and Firefox have only the print window. */
export const canReach = (reach: Printer['reach']): boolean =>
  reach === 'system' ||
  (reach === 'usb' && usbOf() !== undefined) ||
  (reach === 'bluetooth' && bluetoothOf() !== undefined);
type Printer = { readonly reach: Reach | 'helper' };

/** Windows keeps USB printers for itself, so there the print window is the way that works. */
export const usualReach = (): Reach => (!isWindows() && canReach('usb') ? 'usb' : 'system');

/** Only from a tap, because the browser asks which printer. Undefined when none was chosen. */
export async function pickPrinter(reach: Reach | 'helper'): Promise<Link | undefined> {
  if (reach === 'usb') return pickUsb();
  if (reach === 'bluetooth') return pickBluetooth();
  return reach === 'system' ? { reach } : undefined;
}

/** `choose`: only a person can find it again, by choosing it once more. */
export async function checkPrinter(link: Link): Promise<Trouble | 'choose' | undefined> {
  if (link.reach === 'usb') return checkUsb(link);
  if (link.reach === 'system') return undefined;
  return (await knowsBluetooth(link)) ? checkBluetooth(link) : 'choose';
}

export function sendSlip(link: Link, slip: Slip, logo?: Logo): Promise<Outcome> {
  const bytes = slipBytes(slip, logo);
  return link.reach === 'usb' ? sendUsb(link, bytes) : sendBluetooth(link, bytes);
}
