/**
 * What this browser must remember about sign-in across reloads. No names, numbers or PINs.
 * A browser that refuses storage only loses these safeguards while offline.
 */
const read = (key: string) => {
  try {
    return window.localStorage.getItem(`flicker.${key}`) ?? undefined;
  } catch {
    return undefined;
  }
};

const write = (key: string, value: string | undefined) => {
  try {
    if (value === undefined) window.localStorage.removeItem(`flicker.${key}`);
    else window.localStorage.setItem(`flicker.${key}`, value);
  } catch {
    // Private windows may refuse.
  }
};

export const flags = {
  /**
   * Locked, or someone signed in without the internet, and the server has not heard. Until it has,
   * the sign-in it still holds is never used.
   */
  unheard: () => read('unheard') !== undefined,
  setUnheard: (on: boolean) => write('unheard', on ? '1' : undefined),
  /** This browser was one of the restaurant's devices, so a refusal means it was removed. */
  wasDevice: () => read('device') !== undefined,
  setDevice: (on: boolean) => write('device', on ? '1' : undefined),
  /** When someone last touched the screen, in any tab. */
  lastActive: () => Number(read('active') ?? 0),
  setActive: (at: number) => write('active', String(at)),
};
