import { useServer } from '@flicker/dock-sdk/ui';
import { Printer } from 'lucide-react';
import { PRINTERS, PRINTING_PATH, slipCount, type JobPage } from './model';

/** On Home, also of devices without a printer. */
export default function Needs() {
  const { data } = useServer<JobPage>(`${PRINTING_PATH}/jobs?show=open`, {
    live: true,
    liveEveryMs: 5_000,
  });
  const failed = data?.jobs.filter((j) => j.state === 'failed' && j.kind !== 'test').length;
  if (!failed) return null;
  return (
    <li>
      <a href={PRINTERS} className="flex min-h-14 items-center gap-3 px-4 py-2">
        <Printer aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="text-label-lg">{slipCount(failed)} did not print</span>
      </a>
    </li>
  );
}
