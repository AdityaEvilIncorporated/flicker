import { z } from 'zod';

/**
 * Words a person typed, as others will read them: no control characters (Postgres refuses a zero
 * byte), nothing that turns the direction of the text round, and something that can be seen.
 */
export const typed = (max: number, visible: RegExp, lines = false) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !(lines ? /[^\P{Cc}\n\r\t]/u : /\p{Cc}/u).test(text))
    .refine((text) => !/\p{Bidi_Control}/u.test(text))
    .refine((text) => visible.test(text));
/** At least one letter or number. */
export const NAMED = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u;
/** At least one letter, number or sign. */
export const SAID = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}\p{P}\p{S}]/u;
