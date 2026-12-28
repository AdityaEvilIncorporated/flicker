import { z } from 'zod';

/** Every record's id. The device makes it, so a record saved offline keeps the same id for ever. */
export const recordId = z.uuid();

/** A name people type: trimmed, 1 to 120 characters. The database checks the same limits. */
export const displayName = z.string().trim().min(1).max(120);
