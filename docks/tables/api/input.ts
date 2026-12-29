import { recordId, NOT_STORABLE, storable } from '@flicker/schemas';
import { z } from 'zod';

/** As many as the list of tables for other docks holds. */
export const MAX_TABLES = 500;
export const MAX_SECTIONS = 50;
/** As many as one sitting's record can name. */
export const MAX_TABLES_OF_A_PARTY = 50;

const id = recordId.toLowerCase();
/** Short enough for a tile. */
const shortName = z.string().trim().min(1).max(40).refine(storable, NOT_STORABLE);
const distinct = <T>(key: (entry: T) => string) =>
  [(list: readonly T[]) => new Set(list.map(key)).size === list.length, 'The same twice'] as const;

const seats = z.int().min(1).max(200);
const shape = z.enum(['square', 'round', 'long']);
const plan = z.strictObject({ x: z.int().min(0).max(999), y: z.int().min(0).max(999) }).nullable();
const version = z.int().min(1);

/** New sections and tables, all or none. `id` is the change. The tables may use the new sections. */
export const addInput = z
  .strictObject({
    id,
    sections: z
      .array(z.strictObject({ id, name: shortName }))
      .max(MAX_SECTIONS)
      .refine(...distinct((s: { id: string }) => s.id))
      .default([]),
    tables: z
      .array(
        z.strictObject({
          id,
          name: shortName,
          sectionId: id.nullable(),
          seats,
          shape: shape.default('square'),
          plan: plan.default(null),
        }),
      )
      .max(200)
      .refine(...distinct((t: { id: string }) => t.id)),
  })
  .refine((v) => v.sections.length + v.tables.length > 0, 'Nothing to add');
export type AddInput = z.infer<typeof addInput>;

export const sectionInput = z.strictObject({ version, name: shortName });
export const tableInput = z.strictObject({
  version,
  name: shortName,
  sectionId: id.nullable(),
  seats,
  shape,
});
export const versionOnly = z.strictObject({ version });

const inOrder = z.array(z.strictObject({ id, sectionId: id.nullable() })).max(MAX_TABLES);

/**
 * The whole floor: every section and table in use, in the order people see them. `from` is what the
 * screen showed when the person began, so that somebody else's change is not undone.
 */
export const layoutInput = z.strictObject({
  from: z.strictObject({ sectionIds: z.array(id).max(MAX_SECTIONS), tables: inOrder }),
  sectionIds: z
    .array(id)
    .max(MAX_SECTIONS)
    .refine(...distinct((s: string) => s)),
  tables: z
    .array(z.strictObject({ id, sectionId: id.nullable(), plan }))
    .max(MAX_TABLES)
    .refine(...distinct((t: { id: string }) => t.id)),
});
export type LayoutInput = z.infer<typeof layoutInput>;

export const codesInput = z.strictObject({ tableIds: z.array(id).min(1).max(MAX_TABLES) });
export const replaceCodeInput = z.strictObject({ codeId: id });

/** The main table first. */
const partyTables = z
  .array(id)
  .min(1)
  .max(MAX_TABLES_OF_A_PARTY)
  .refine(...distinct((t: string) => t));
const guests = z.int().min(1).max(999).nullable();

/** `id` is the new sitting's. */
export const seatInput = z.strictObject({ id, tableIds: partyTables, guests });
export const guestsInput = z.strictObject({ guests });
export const billInput = z.strictObject({ bill: z.enum(['none', 'due', 'paid']) });
/** `from` is where the screen showed them, so that a move made meanwhile is not undone. */
export const moveInput = z.strictObject({ from: partyTables, to: partyTables });
export const mergeInput = z.strictObject({ into: id });

export const freeInput = z.strictObject({
  /** The waiter knows that something paid was not served. */
  unservedOk: z.boolean().default(false),
  /** Only to close a table with something unpaid. */
  unpaid: z
    .strictObject({
      /** What the manager saw. Null when there was only a mark and no amount. */
      owedPaise: z.int().min(1).nullable(),
      reason: z.enum(['left_without_paying', 'complimentary', 'mistake', 'other']),
      note: z.string().trim().min(1).max(300).refine(storable, NOT_STORABLE).nullable(),
      /** From `POST /api/approvals`. Null for an owner signed in by email, who has no PIN here. */
      approvalId: id.nullable(),
    })
    .refine((v) => v.reason !== 'other' || v.note !== null, 'Say why')
    .optional(),
});
export type FreeInput = z.infer<typeof freeInput>;
