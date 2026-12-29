import { useEffect } from 'react';
import { DockSlot, useServer } from '@flicker/dock-sdk/ui';
import { Empty } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { LIST, ROW, RowText, Waiting } from '../base/parts';
import { useOfflineStatus, warnings } from '../offline/SyncBadge';
import { useNewVersion } from './new-version';

interface Alert {
  title: string;
  note?: string;
  href?: string;
}

export default function Alerts() {
  const status = useOfflineStatus();
  const version = useNewVersion();
  // The device's own count covers only what it heard last, and an owner by email has none.
  const { data, error, reload } = useServer<{ records: unknown[] }>('/api/sync/records');
  // Asked again when the internet is back or something was sent.
  const { online, waiting, attention } = status;
  useEffect(() => {
    if (online) reload({ background: true });
  }, [online, waiting, attention, reload]);
  const toCheck = (data?.records.length ?? status.attention) + status.stuck;

  // Storage and 14 day warnings already stand above every screen.
  const warned = warnings(status).length > 0;
  const alerts: Alert[] = [];
  if (status.device === 'needs_setup') {
    alerts.push({ title: 'This device must be set up again', note: 'Ask the owner.' });
  }
  if (toCheck > 0) {
    alerts.push({
      title: toCheck === 1 ? '1 record needs a look' : `${toCheck} records need a look`,
      href: '#/records/review',
    });
  }
  if (status.waiting > 0) {
    alerts.push({
      title: `${status.waiting} waiting to be sent`,
      note: status.online ? 'Sending now.' : 'They send when the internet is back.',
      href: '#/records',
    });
  }
  if (version) alerts.push({ title: 'A new version is ready', href: '#/update' });

  return (
    <>
      <ul aria-label="Alerts" className={`${LIST} hidden has-[li]:block`}>
        {alerts.map((alert) => (
          <li key={alert.title}>
            {alert.href ? (
              <a href={alert.href} className={ROW}>
                <RowText title={alert.title} note={alert.note} />
                <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
              </a>
            ) : (
              <div className={ROW}>
                <RowText title={alert.title} note={alert.note} />
              </div>
            )}
          </li>
        ))}
        {/* Features add their own, such as an order that is ready. */}
        <DockSlot name="alerts" />
      </ul>
      {/* Without the server's answer, "nothing" would be a guess. */}
      {data === undefined ? (
        <Waiting error={error} retry={() => reload()} />
      ) : (
        alerts.length === 0 &&
        !warned && (
          <div className="[ul:has(li)~&]:hidden">
            <Empty title="Nothing needs you" />
          </div>
        )
      )}
    </>
  );
}
