import { useServer } from '@flicker/dock-sdk/ui';

export default function NoteCount() {
  const { data } = useServer<{ total: number }>('/api/docks/hello/notes?limit=1');
  if (!data) return null;
  return (
    <li>
      <p className="text-caption text-on-surface-variant">Notes</p>
      <p className="text-heading tabular-nums">{data.total}</p>
    </li>
  );
}
