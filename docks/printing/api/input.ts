import { displayName, SAID, typed } from '@flicker/schemas';
import { z } from 'zod';
import { id } from '../offline-bodies';

const printerFields = {
  name: displayName.max(60),
  paperMm: z.union([z.literal(58), z.literal(80)]),
  /** The Print Helper comes later. */
  reach: z.enum(['system', 'usb', 'bluetooth']),
  purpose: z.enum(['bills', 'kitchen', 'both']),
};

/** `outletId` is needed only from somebody who is not at a device. */
export const newPrinterInput = z.strictObject({
  outletId: id.nullable().default(null),
  ...printerFields,
});
export const printerInput = z.strictObject(printerFields).partial();
export type PrinterChange = z.output<typeof printerInput>;

const wish = z.enum(['always', 'ask', 'never']);
export const settingsInput = z.strictObject({
  bills: wish,
  kitchen: wish,
  footer: typed(300, SAID, true).nullable(),
});

/** A PBM picture (P4) in base64, or null for none. */
export const logoInput = z.strictObject({ pbm: z.base64().max(17_000).nullable() });

export const listInput = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  show: z.enum(['open', 'all']).default('open'),
});

/** `takeId` is made by the device: the same again gets the same job. */
export const takeInput = z.strictObject({
  takeId: id,
  printerId: id,
  /** Only this one. Otherwise the one that has waited longest. */
  jobId: id.nullable().default(null),
});
export const copyInput = z.strictObject({ printerId: id.nullable().default(null) });
export const renewInput = z.strictObject({ takeId: id });

/** Why nothing came out. After `no_answer` it may have printed all the same. */
export const PRINT_ERRORS = [
  'not_reached',
  'no_paper',
  'cover_open',
  'refused',
  'no_answer',
  'closed_by_person',
  'other',
] as const;
export const resultInput = z.discriminatedUnion('result', [
  z.strictObject({ takeId: id, result: z.literal('printed') }),
  z.strictObject({ takeId: id, result: z.literal('failed'), error: z.enum(PRINT_ERRORS) }),
]);
export type ResultInput = z.output<typeof resultInput>;
