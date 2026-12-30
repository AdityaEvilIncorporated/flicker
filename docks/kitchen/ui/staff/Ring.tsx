import { useEffect, useState } from 'react';
import { STATION, useRing, useSound } from './alert';
import { useTickets } from './data';
import { KITCHEN_PATH } from './model';
import { useIsBoardShown } from './shown';

/** Lets new tickets sound while another page of the app is open. Shows nothing. */
export default function Ring() {
  return useIsBoardShown() ? null : <Listen />;
}

function Listen() {
  const [station, setStation] = useState(() => localStorage.getItem(STATION) ?? '');
  const { data, error } = useTickets(
    `${KITCHEN_PATH}/board${station ? `?station=${station}` : ''}`,
  );
  // A station that was removed meanwhile.
  const gone = station !== '' && error?.status === 404;
  useEffect(() => {
    if (!gone) return;
    localStorage.removeItem(STATION);
    setStation('');
  }, [gone]);
  useSound();
  useRing(data?.tickets, station);
  return null;
}
