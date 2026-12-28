const MAX_ENTRIES = 10_000;
/** How long a found answer is kept. */
const FOUND_MS = 30_000;
/** Shorter, so that someone who has just signed in is not treated as a stranger for long. */
const NOT_FOUND_MS = 10_000;

/**
 * Remembers for a moment who a sign-in belongs to, so that a flood that repeats one sign-in does
 * not reach the database each time. For counting requests only, never for deciding what someone
 * may do: a sign-in that has just ended is still remembered here.
 */
export function rememberBriefly(now: () => number) {
  const entries = new Map<string, { readonly value: string | undefined; readonly until: number }>();
  return async (key: string, find: () => Promise<string | undefined>) => {
    const known = entries.get(key);
    if (known !== undefined && known.until > now()) return known.value;
    const value = await find();
    entries.delete(key);
    const [oldest] = entries.keys();
    if (entries.size >= MAX_ENTRIES && oldest !== undefined) entries.delete(oldest);
    entries.set(key, { value, until: now() + (value === undefined ? NOT_FOUND_MS : FOUND_MS) });
    return value;
  };
}
