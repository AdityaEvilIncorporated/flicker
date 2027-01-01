/**
 * What this browser must remember about sign-in across reloads. No names, numbers or PINs.
 * A browser that refuses storage remembers until the page is closed.
 */
const inMemory = new Map<string, string>();
const read = (key: string) => {
  try {
    return inMemory.get(key) ?? window.localStorage.getItem(`flicker.${key}`) ?? undefined;
  } catch {
    return inMemory.get(key);
  }
};

const write = (key: string, value: string | undefined) => {
  inMemory.delete(key);
  try {
    if (value === undefined) window.localStorage.removeItem(`flicker.${key}`);
    else window.localStorage.setItem(`flicker.${key}`, value);
  } catch {
    // Private windows may refuse.
    if (value !== undefined) inMemory.set(key, value);
  }
};

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
window.addEventListener('storage', changed);

export const flags = {
  /** Told after `unheard` may have changed, also in another tab. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /**
   * Locked, or someone signed in without the internet, and the server has not heard. Until it has,
   * the sign-in it still holds is never used.
   */
  unheard: () => read('unheard') !== undefined,
  setUnheard(on: boolean) {
    write('unheard', on ? '1' : undefined);
    changed();
  },
  /** This browser was one of the restaurant's devices, so a refusal means it was removed. */
  wasDevice: () => read('device') !== undefined,
  setDevice: (on: boolean) => write('device', on ? '1' : undefined),
  /** This browser showed a request for a restaurant, so its owner may come back to look for the answer. */
  requested: () => read('requested') !== undefined,
  setRequested: (on: boolean) => write('requested', on ? '1' : undefined),
  /** When someone last touched the screen, in any tab. */
  lastActive: () => Number(read('active') ?? 0),
  setActive: (at: number) => write('active', String(at)),
};
