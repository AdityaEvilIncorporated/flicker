import { useEffect, useState } from 'react';

const SETTLE_MS = 1_000;

/**
 * True for a moment after `key` changes. Wet hands tap twice, and the second tap must not land on the
 * next step, or on the ticket that slid into this place.
 */
export function useSettling(key: string): boolean {
  const [seen, setSeen] = useState(key);
  const [settling, setSettling] = useState(false);
  if (seen !== key) {
    setSeen(key);
    setSettling(true);
  }
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling, seen]);
  return settling;
}
