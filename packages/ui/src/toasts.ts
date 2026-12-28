export type Toast = { id: number; message: string; failed: boolean };

/** Keeps every unread failure and the two newest successes. */
export function addToast(all: Toast[], added: Toast): Toast[] {
  const next = [...all, added];
  const successes = next.filter((t) => !t.failed).slice(-2);
  return next.filter((t) => t.failed || successes.includes(t));
}
