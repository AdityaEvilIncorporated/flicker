import { workAt } from '@flicker/dock-sdk/ui';
import { ChevronDown } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import type { Outlet } from './session';

/** All outlets together, where a screen can show that. */
const ALL = 'all';
const keyOf = (restaurantId: string) => `flicker.outlet.${restaurantId}`;

function remembered(restaurantId: string): string | undefined {
  try {
    return window.localStorage.getItem(keyOf(restaurantId)) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Which outlet an owner looks at on their own browser. A shared device has its own, so there this
 * does nothing, and neither does it for a restaurant with one outlet.
 */
export function useOutlet(
  restaurantId: string,
  outlets: readonly Outlet[] | undefined,
  /** One of them, all together as well, or nothing that belongs to an outlet. */
  shows: 'one' | 'across' | 'none',
) {
  const across = shows === 'across';
  const [wanted, setWanted] = useState(() => remembered(restaurantId));
  // A report begins with all of them, whichever outlet the other screens show.
  const [onAcross, setOnAcross] = useState(ALL);
  const find = (id: string | undefined) => outlets?.find((o) => o.id === id);
  const one = find(wanted) ?? outlets?.find((o) => !o.closed) ?? outlets?.[0];
  const chosen = shows === 'none' ? undefined : across ? find(onAcross) : one;
  const outletId = chosen?.id;
  // Before any screen asks for something, and none is left behind for who comes next.
  useLayoutEffect(() => {
    workAt(outletId);
    return () => workAt(undefined);
  }, [outletId]);

  const choose = (id: string) => {
    if (across) setOnAcross(id);
    if (id === ALL) return;
    setWanted(id);
    try {
      window.localStorage.setItem(keyOf(restaurantId), id);
    } catch {
      // Chosen until the next load.
    }
  };
  // A new key draws the screen afresh, so that nothing of one outlet stays on another's.
  return { shows, chosen, choose, drawnFor: `${shows}-${outletId ?? ALL}` };
}

export function OutletChoice({
  outlets,
  place: { shows, chosen, choose },
}: {
  outlets: readonly Outlet[];
  place: ReturnType<typeof useOutlet>;
}) {
  return (
    <span className="relative">
      <select
        aria-label="Outlet"
        value={chosen?.id ?? ALL}
        onChange={(e) => choose(e.target.value)}
        className="h-touch max-w-36 cursor-pointer appearance-none truncate rounded bg-surface-high pr-8 pl-3 text-label-lg sm:max-w-60"
      >
        {shows === 'across' && <option value={ALL}>All outlets</option>}
        {outlets.map(({ id, name, closed }) => (
          <option key={id} value={id}>
            {closed ? `${name} (closed)` : name}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2 size-5 -translate-y-1/2"
      />
    </span>
  );
}
