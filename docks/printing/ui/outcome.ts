/** What came of sending a slip. `no_answer`: some of it was sent, so it may be on paper. */
export type Trouble = 'not_reached' | 'no_paper' | 'cover_open' | 'refused' | 'no_answer';
export type Outcome = 'printed' | Trouble | 'closed_by_person';

/** Ends a wait for a printer that never answers. */
export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer')), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
