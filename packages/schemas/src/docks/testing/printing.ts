import { printingCalls, type JobState } from '../printing';
import { makeFake, no, yes } from './fake';

/** A pretend Printing. What it was asked to print is in `asked`. */
export function fakePrinting() {
  const jobs = new Map<string, { jobId: string; state: JobState }>();
  let wish: 'always' | 'ask' | 'never' = 'always';
  const fake = makeFake(printingCalls, {
    print: ({ changeId, thingId, partId, content, copy, asked }) => {
      const key = `${content.kind} ${thingId} ${partId ?? ''}`;
      const there = jobs.get(key);
      if (copy) return yes({ jobId: changeId, state: 'waiting' });
      if (there !== undefined) return yes(there);
      if (wish === 'never' && !asked) return yes({ jobId: null, state: 'not_wanted' });
      const job = {
        jobId: changeId,
        state: wish === 'ask' && !asked ? ('asking' as const) : ('waiting' as const),
      };
      jobs.set(key, job);
      return yes(job);
    },
  });
  return {
    ...fake,
    /** What the restaurant chose for its slips. */
    setWish(value: typeof wish) {
      wish = value;
    },
    refuseNext: (reason: 'outlet_needed' | 'customer_gone' | 'not_available') =>
      fake.answerNext('print', no(reason)),
  };
}
