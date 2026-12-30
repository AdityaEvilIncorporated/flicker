/**
 * Takeaway orders that this phone sent and got no answer to, so the restaurant may have them. Kept
 * over a reload, as ids only: nothing of who ordered or what stays on the phone.
 */
const PREFIX = 'menu:tries:';
/** After this the restaurant has long dealt with it. */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** As many as the server looks up at once. */
const MOST = 20;

interface Try {
  readonly id: string;
  readonly at: number;
}

/** A phone may refuse storage. Then they last as long as the page. */
const inMemory = new Map<string, readonly Try[]>();

function read(code: string): readonly Try[] {
  let found: unknown = inMemory.get(code);
  try {
    found ??= JSON.parse(localStorage.getItem(PREFIX + code) ?? '[]');
  } catch {
    // None that can be read.
  }
  if (!Array.isArray(found)) return [];
  return (found as Partial<Try>[]).flatMap(({ id, at }) =>
    typeof id === 'string' && typeof at === 'number' && Date.now() - at < KEEP_MS
      ? [{ id, at }]
      : [],
  );
}

function write(code: string, tries: readonly Try[]) {
  inMemory.delete(code);
  try {
    if (tries.length === 0) localStorage.removeItem(PREFIX + code);
    else localStorage.setItem(PREFIX + code, JSON.stringify(tries));
  } catch {
    inMemory.set(code, tries);
  }
}

export const tries = {
  /** Oldest first. */
  of: (code: string) => read(code).map((t) => t.id),
  /** Before it is sent: the page may be closed before the answer. */
  add: (code: string, id: string) =>
    write(code, [...read(code).filter((t) => t.id !== id), { id, at: Date.now() }].slice(-MOST)),
  drop: (code: string, id: string) =>
    write(
      code,
      read(code).filter((t) => t.id !== id),
    ),
  clear: (code: string) => write(code, []),
};
