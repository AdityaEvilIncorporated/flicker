import { displayName, recordId } from '@flicker/schemas';
import { z } from 'zod';
import { categoryInput, itemInput, soldOutInput, timedMenuInput } from './api/input';

/**
 * What a device saves without internet and sends later, read by the server and by the screens that
 * show or pass on such a record. It runs in both.
 */

const id = recordId.toLowerCase();
const version = z.int().min(1);

/** The record's own id is the new item's, category's or timed menu's. */
const added = <S extends z.ZodType>(record: S) => z.strictObject({ record });
/**
 * `was` is what the device showed before the change, with its own unsent changes. The server goes by
 * it and not by `version`, which says nothing about what another device did in between. `version` is
 * there to know the same change again if it had reached the route.
 */
const edited = <S extends z.ZodType>(record: S) =>
  z.strictObject({ id, version, was: record, record });
const archived = <S extends z.ZodType>(record: S) => z.strictObject({ id, version, was: record });

export const offlineBodies = {
  'menu.item.add': added(itemInput),
  'menu.item.edit': edited(itemInput),
  'menu.item.archive': archived(itemInput),
  'menu.category.add': added(categoryInput),
  'menu.category.edit': edited(categoryInput),
  'menu.category.archive': archived(categoryInput),
  'menu.timed.add': added(timedMenuInput),
  'menu.timed.edit': edited(timedMenuInput),
  'menu.timed.archive': archived(timedMenuInput),
  /** The name is only for people who read the record. The server goes by the id. */
  'menu.stock.mark': soldOutInput.extend({ name: displayName }),
} as const;

type Bodies = typeof offlineBodies;
export type MenuKind = keyof Bodies;
export type BodyOf<K extends MenuKind> = z.output<Bodies[K]>;
