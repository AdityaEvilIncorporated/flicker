import { Button, Chip, Empty, Table } from '@flicker/ui';
import { useLoad } from '../api';
import { BackLink, Panel, Ready, Row, Rows } from '../parts';
import type { HealthPage } from '../types';
import { dayAndTime } from '../words';

const good = (ok: boolean) =>
  ok ? <Chip status="ready" label="Good" /> : <Chip status="overdue" label="Look now" />;

export function Health() {
  const page = useLoad<HealthPage>('health');
  return (
    <div className="flex flex-col gap-4">
      <BackLink to="">Home</BackLink>
      <Ready from={page}>
        {({ databases, report, backups }) => (
          <>
            <Panel
              action={
                <Button look="quiet" onClick={page.reload}>
                  Check again
                </Button>
              }
              title="Now"
            >
              <Rows>
                <Row title="Accounts database" end={good(databases.control === 'ok')} />
                <Row title="Restaurant database" end={good(databases.data === 'ok')} />
                {report && (
                  <Row
                    title="Faults in the last 10 minutes"
                    text={`Counting since the server started, ${dayAndTime(report.since)}`}
                    end={good(report.ok)}
                  />
                )}
              </Rows>
            </Panel>
            {backups && (
              <Panel action={good(!backups.old)} title="Backups">
                <p className="text-on-surface-variant">
                  {backups.lastGood === null
                    ? 'No backup has worked yet.'
                    : `Last good backup ${dayAndTime(backups.lastGood)}.`}
                  {backups.old && backups.lastGood !== null && ' It is more than a day old.'}
                </p>
                <Rows>
                  {backups.runs.map((run) => (
                    <Row
                      key={run.at}
                      title={dayAndTime(run.at)}
                      end={<span className="text-label-lg">{run.ok ? 'Done' : 'Failed'}</span>}
                    />
                  ))}
                </Rows>
              </Panel>
            )}
            {report && report.faults.length > 0 ? (
              <Table
                caption="Faults"
                rows={report.faults}
                rowKey={(f) =>
                  JSON.stringify([
                    f.event,
                    f.errorCode,
                    f.pgCode,
                    f.route,
                    f.dockId,
                    f.eventType,
                    f.screen,
                  ])
                }
                columns={[
                  {
                    head: 'What',
                    cell: (f) => (
                      <span className="wrap-anywhere">
                        {[f.event, f.errorCode, f.pgCode, f.eventType].filter(Boolean).join(' ')}
                      </span>
                    ),
                  },
                  {
                    head: 'Where',
                    cell: (f) => (
                      <span className="wrap-anywhere">
                        {[f.route, f.dockId, f.screen].filter(Boolean).join(' ')}
                      </span>
                    ),
                  },
                  { head: 'Times', numeric: true, cell: (f) => f.count },
                  { head: 'Last', cell: (f) => dayAndTime(f.lastAt) },
                ]}
              />
            ) : (
              <Empty title="No faults">None since the server started.</Empty>
            )}
          </>
        )}
      </Ready>
    </div>
  );
}
