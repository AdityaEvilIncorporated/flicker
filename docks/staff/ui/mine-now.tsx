import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { useUnsent } from './common';
import { clockText, STAFF_PATH, stayOf, type Mine } from './model';

/** Beside "Check in and shifts" on the home screen. */
export default function Now() {
  const { person } = useSignedIn();
  const { data, reload } = useServer<Mine>(`${STAFF_PATH}/mine`, { live: true, keep: true });
  const records = useUnsent(reload);
  if (!data?.person) return null;
  const { stay } = stayOf(data.current, records ?? [], person.staffId);
  return stay ? `In since ${clockText(stay.inAt)}` : 'Not checked in';
}
