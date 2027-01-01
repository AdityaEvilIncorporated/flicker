import { useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { PATH, PRIZES, type Kind } from './model';

/** On a bill: the way to its scratch card and its guest. Nothing when no game runs. */
export default function BillGames({ context, canChange }: PartProps) {
  const { billId = '' } = context;
  const { data } = useServer<{ running: Kind[] }>(`${PATH}/ready`);
  if (!data || data.running.length === 0 || !canChange) return null;
  return (
    <a
      href={`${PRIZES}/for/${billId}`}
      className="flex min-h-touch items-center justify-center rounded bg-surface-high px-4 text-center text-label-lg"
    >
      {data.running.includes('scratch') ? 'Scratch card and games' : 'Streak and friends'}
    </a>
  );
}
