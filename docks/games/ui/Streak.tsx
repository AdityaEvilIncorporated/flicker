import { Check } from 'lucide-react';
import type { StreakView } from './model';
import { comeText, periodsText } from './words';

/** One mark for each day, week or month of the streak. */
export function Streak({ streak }: { streak: StreakView }) {
  const { done, times, every } = streak;
  return (
    <div className="flex flex-col gap-3">
      <p className="figure text-headline">
        {done} of {periodsText(times, every)}
      </p>
      <span aria-hidden className="flex flex-wrap gap-1.5">
        {Array.from({ length: times }, (_, i) => (
          <span
            key={i}
            className={`flex h-9 min-w-6 max-w-12 flex-1 basis-6 items-center justify-center rounded-sm ${
              i < done ? 'bg-inverse-surface text-inverse-on-surface' : 'bg-surface-high'
            }`}
          >
            {i < done && <Check className="size-4" />}
          </span>
        ))}
      </span>
      <p>{comeText(streak)}</p>
    </div>
  );
}
