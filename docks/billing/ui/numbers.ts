import { callServer, isNoAnswer, type DockDevice } from '@flicker/dock-sdk/ui';
import { financialYear } from '@flicker/money';
import { lastSequence } from '../calc';
import type { BillNumber, Business, OfflineBill, TaxRules } from '../offline-bodies';
import { BILLING_PATH } from './model';
import { KIND } from './shown';

/** What this device numbers its bills with, and all it needs to make them without internet. */
export interface Mine {
  /** Until the first answer there is none, and no bill can be made. */
  series: string | null;
  /** The last number it gave out, by financial year. */
  last: Readonly<Record<string, number>>;
  /** Null: the owner has not set the tax. */
  rules: TaxRules | null;
  /** Null: the restaurant is not approved or has not given its legal details. */
  business: Business | null;
  /** Stays the same until an answer arrives, so that a lost answer costs no series. */
  askId: string;
}

interface Answer {
  series: string;
  financialYear: string;
  last: number;
  rules: TaxRules | null;
  business: Business | null;
}

const start = (): Mine => ({
  series: null,
  last: {},
  rules: null,
  business: null,
  askId: crypto.randomUUID(),
});

const NAME = 'numbers';
export const readMine = (device: DockDevice) => device.change<Mine>(NAME, (now) => now ?? start());

const yearOn = async (device: DockDevice) => financialYear(new Date(await device.time()));

/** Numbers of bills on this device that the server may not have, such as after a copy was put back. */
const usedOn = async (device: DockDevice, series: string, year: string) =>
  (await device.records()).flatMap(({ kind, body }) => {
    const number = kind === KIND.issue ? (body as Partial<OfflineBill>).number : undefined;
    return number?.series === series && number.financialYear === year ? [number.sequence] : [];
  });

/** Asks the server for this device's series, and for the tax and the details as they are now. */
export async function askMine(device: DockDevice): Promise<Mine> {
  const before = await readMine(device);
  // The latest year it counted in. If that is ahead of the server's, the clock was wrong.
  const year = Object.keys(before.last).sort().at(-1) ?? (await yearOn(device));
  const { series } = before;
  const known =
    series === null ? null : { series, financialYear: year, last: before.last[year] ?? 0 };
  const answer = await callServer<Answer>(`${BILLING_PATH}/numbers/mine`, {
    method: 'POST',
    body: { known },
    recordId: before.askId,
    background: true,
    timeoutMs: 8_000,
  });
  return device.change<Mine>(NAME, (now = before) => {
    const isSame = now.series === answer.series;
    const last = isSame ? now.last : {};
    return {
      series: answer.series,
      last: {
        ...last,
        [answer.financialYear]: Math.max(last[answer.financialYear] ?? 0, answer.last),
      },
      rules: answer.rules,
      business: answer.business,
      askId: crypto.randomUUID(),
    };
  });
}

/**
 * The next number of this device. When this resolves it is on the disk as given out, so no other tab
 * and no later day gives it out again.
 */
export async function nextNumber(device: DockDevice, atLeast = 1): Promise<BillNumber> {
  const year = await yearOn(device);
  let mine = await readMine(device);
  if (mine.series === null) mine = await askMine(device);
  if (mine.series !== null && (mine.last[year] ?? 0) >= lastSequence(mine.series)) {
    try {
      mine = await askMine(device);
    } catch (error) {
      if (!isNoAnswer(error)) throw error;
    }
  }
  const { series } = mine;
  if (series === null) throw new Error('No series');
  const used = await usedOn(device, series, year);
  let given = 0;
  await device.change<Mine>(NAME, (now = mine) => {
    given = Math.max(now.last[year] ?? 0, atLeast - 1, ...used) + 1;
    return { ...now, last: { ...now.last, [year]: given } };
  });
  return { series, financialYear: year, sequence: given };
}
