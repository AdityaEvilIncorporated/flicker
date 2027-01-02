/** No phone number is shorter, and no name needs this many. */
const DIGITS_OF_A_NUMBER = 6;

/**
 * Whether a name holds a phone number, however it is spaced and in any script's digits. A name is
 * shown to staff who may not see numbers, so a number must not stand there.
 */
export const holdsNumber = (name: string): boolean =>
  (name.match(/\p{Nd}/gu)?.length ?? 0) >= DIGITS_OF_A_NUMBER;
