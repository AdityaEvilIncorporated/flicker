import { useServer } from '@flicker/dock-sdk/ui';
import { rupees, SHIFTS_PATH } from './model';

/** Beside "Cash on you" on the home screen. */
export default function Now() {
  const { data } = useServer<{ heldPaise: number }>(`${SHIFTS_PATH}/mine`, { live: true });
  return data && (data.heldPaise === 0 ? 'None' : rupees(data.heldPaise));
}
