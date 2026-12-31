import { useEffect, useState } from 'react';
import type { Call } from './data';

export type OpenCall = Call & { readonly mayCallAgain: boolean };

/** A waiter who said they are coming and did not can be asked again after a while. */
export function useOpenCalls(calls: readonly Call[] | undefined): readonly OpenCall[] {
  const [askAgain, setAskAgain] = useState<readonly string[]>([]);
  useEffect(() => {
    const timers = (calls ?? []).flatMap((call) =>
      call.againInSeconds === null
        ? []
        : [
            setTimeout(
              () => setAskAgain((ids) => [...ids, call.callId]),
              call.againInSeconds * 1000,
            ),
          ],
    );
    return () => timers.forEach(clearTimeout);
  }, [calls]);
  return (calls ?? []).map((call) => ({
    ...call,
    mayCallAgain: call.againInSeconds === 0 || askAgain.includes(call.callId),
  }));
}
