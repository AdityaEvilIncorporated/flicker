export type Toast = {
  id: number;
  message: string;
  failed: boolean;
  /** What was tried, so that a later try at the same thing takes the place of this message. */
  about?: string | undefined;
  /** The screen it was shown on. */
  at?: string | undefined;
};

/** Keeps every unread failure once, and the two newest successes. */
export function addToast(all: Toast[], added: Toast): Toast[] {
  const said = (t: Toast) =>
    (added.about !== undefined && t.about === added.about) ||
    (t.failed && added.failed && t.message === added.message);
  const next = [...all.filter((t) => !said(t)), added];
  const successes = next.filter((t) => !t.failed).slice(-2);
  return next.filter((t) => t.failed || successes.includes(t));
}

/** What was tried has now worked, so its failure is no longer true. */
export const withoutFailed = (all: Toast[], about: string): Toast[] =>
  all.filter((t) => !t.failed || t.about !== about);

/** Another screen has opened. A failure belongs to the screen where it happened. */
export const onScreen = (all: Toast[], at: string): Toast[] =>
  all.filter((t) => !t.failed || t.at === at);
