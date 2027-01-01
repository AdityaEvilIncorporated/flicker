/** A mouse and a wide screen, so most likely a keyboard too. Nothing here opens a phone's keys. */
export const atKeyboard = () =>
  window.matchMedia('(width >= 64rem) and (hover: hover) and (pointer: fine)').matches;
