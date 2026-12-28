export const PIN_LENGTH = 4;

/** The PIN after one key: a digit, "Backspace" or "Delete" (clear). Other keys change nothing. */
export function pinKey(pin: string, key: string): string {
  if (key === 'Delete') return '';
  if (key === 'Backspace') return pin.slice(0, -1);
  if (/^\d$/.test(key) && pin.length < PIN_LENGTH) return pin + key;
  return pin;
}
