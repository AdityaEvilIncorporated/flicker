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
  /** Locked here. The server may not have heard, so it is told again before anyone is let in. */
  locked: () => read('locked') !== undefined,
  setLocked: (on: boolean) => write('locked', on ? '1' : undefined),
  /** Who signed in without the internet. The server may still hold the person before. */
  offlineAs: () => read('offline-as'),
  setOfflineAs: (staffId: string | undefined) => write('offline-as', staffId),
  /** This browser was one of the restaurant's devices, so a refusal means it was removed. */
  wasDevice: () => read('device') !== undefined,
  setDevice: (on: boolean) => write('device', on ? '1' : undefined),
  /** When someone last touched the screen, in any tab. */
  lastActive: () => Number(read('active') ?? 0),
  setActive: (at: number) => write('active', String(at)),
};
