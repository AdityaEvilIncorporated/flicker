import { z } from 'zod';

// Zod tries out `new Function` to build faster checks. The sites' security headers refuse that, and
// the browser reports it as an error. Must run before the first schema is made. Not on the server.
if (!('process' in globalThis)) z.config({ jitless: true });

/** Every record's id. The device makes it, so a record saved offline keeps the same id for ever. */
export const recordId = z.uuid();

/** Postgres cannot keep this character in a text, and would fail while saving. */
export const storable = (text: string) => !text.includes('\0');
export const NOT_STORABLE = 'This has a character that cannot be saved';

/** A name people type: trimmed, 1 to 120 characters. The database checks the same limits. */
export const displayName = z.string().trim().min(1).max(120).refine(storable, NOT_STORABLE);
