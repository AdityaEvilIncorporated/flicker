import { printingCalls, type JobState } from '../printing';
import { makeFake, no, yes } from './fake';

/** A pretend Printing. What it was asked to print is in `asked`. */
export function fakePrinting() {
  const jobs = new Map<string, { jobId: string; state: JobState }>();
  let wish: 'always' | 'ask' | 'never' = 'always';
  let prints = true;
  const fake = makeFake(printingCalls, {
    print: ({ changeId, thingId, partId, content, copy, asked }) => {
      const key = `${content.kind} ${thingId} ${partId ?? ''}`;
      const there = jobs.get(key);
      // As these printers: anything but plain letters is lost.
      const losesText = content.lines.some((l) => /[^ -~]/.test(l.name));
      if (copy) return yes({ jobId: changeId, state: 'waiting', losesText });
      if (there !== undefined) return yes({ ...there, losesText });
      if (wish === 'never' && !asked) return yes({ jobId: null, state: 'not_wanted', losesText });
      const job = {
        jobId: changeId,
        state: wish === 'ask' && !asked ? ('asking' as const) : ('waiting' as const),
      };
      jobs.set(key, job);
      return yes({ ...job, losesText });
    },
    withdraw: ({ kind, thingId, partId }) => {
      const key = `${kind} ${thingId} ${partId ?? ''}`;
      const there = jobs.get(key);
      const printed = there?.state === 'printed' || there?.state === 'taken';
      if (there && !printed) jobs.set(key, { ...there, state: 'skipped' });
      return yes({ state: there?.state ?? null, printed });
    },
    readKitchenPrinting: () => yes({ prints: prints && wish !== 'never' }),
  });
  return {
    ...fake,
    /** As when a device printed it. */
    setPrinted(thingId: string, partId: string | null = null) {
      for (const kind of ['bill', 'kitchen']) {
        const job = jobs.get(`${kind} ${thingId} ${partId ?? ''}`);
        if (job) job.state = 'printed';
      }
    },
    /** What the restaurant chose for its slips. */
    setWish(value: typeof wish) {
      wish = value;
    },
    /** Whether there is a printer for the kitchen. */
    setPrinter(there: boolean) {
      prints = there;
    },
    refuseNext: (reason: 'outlet_needed' | 'customer_gone' | 'not_available') =>
      fake.answerNext('print', no(reason)),
  };
}
