import { useDeviceRecords, useServer } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';
import { Hint, useUnsent } from './common';
import {
  clockText,
  NOW_PATH,
  RULES_HREF,
  sellingNow,
  unsentCount,
  withUnsent,
  type Now,
} from './model';

/** The tabs, the drinks and the rules, as this device knows them. */
export function useBar() {
  const loaded = useServer<Now>(NOW_PATH, { live: true, liveEveryMs: 2_000, keep: true });
  const records = useDeviceRecords();
  const { reload, data } = loaded;
  useUnsent(() => reload());
  return {
    ...loaded,
    reload: () => reload(),
    tabs: data === undefined ? [] : withUnsent(data, records ?? []),
    unsent: unsentCount(records),
  };
}

/** The time, looked at again every 15 seconds, so that a screen left open does not sell too late. */
export function useClock(): Date {
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setAt(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return at;
}

/** Until when alcohol is sold, or why it is not. */
export function SellingNote({ now, at, isOwner }: { now: Now; at: Date; isOwner: boolean }) {
  const selling = sellingNow(now, at);
  if (selling === undefined) {
    return (
      <p role="status" className="rounded bg-secondary-container p-3 text-on-secondary-container">
        {isOwner ? (
          <>
            First set the legal age and the selling hours in{' '}
            <a href={RULES_HREF} className="underline">
              Bar rules
            </a>
            .
          </>
        ) : (
          'The owner has to set the legal age and the selling hours first.'
        )}
      </p>
    );
  }
  if (selling.open) return <Hint>Selling until {clockText(selling.until)}.</Hint>;
  return (
    <p role="status" className="rounded bg-secondary-container p-3 text-on-secondary-container">
      {selling.why === 'dry_day'
        ? `Dry day today: ${selling.name}. No alcohol is sold.`
        : 'Closed now. Alcohol is sold only in the selling hours.'}
    </p>
  );
}
