import { callServer, ServerError, type DockSwitch } from '@flicker/dock-sdk/ui';
import { Button, Chip, Sheet, Toggle, useToast } from '@flicker/ui';
import { useState, type ReactNode } from 'react';
import { useOfflineStatus } from '../offline/SyncBadge';
import { Failure, LIST, Page, ROW, RowText, useSend } from './parts';

/** What the server answers when it wants a yes before switching off. */
interface Refusal {
  affectedDocks?: { dockId: string; name: string }[];
  openItems?: { kind: string; id: string; label: string }[];
  openItemsTotal?: number | null;
  openItemsUnreadable?: boolean;
}

export function Features({
  switches,
  onChanged,
}: {
  switches: readonly DockSwitch[];
  onChanged: () => Promise<unknown>;
}) {
  const [asking, setAsking] = useState<{ dock: DockSwitch; open?: Refusal }>();
  const { busy, error, send, setError } = useSend();
  const { online } = useOfflineStatus();
  const toast = useToast();
  const nameOf = (id: string) => switches.find((s) => s.dockId === id)?.name ?? id;

  const turnOn = (dock: DockSwitch) =>
    void send(async () => {
      await callServer(`/api/docks/${dock.dockId}/enable`, { method: 'POST', body: {} });
      await onChanged();
    });

  const turnOff = (dock: DockSwitch, confirm: boolean) =>
    void send(async () => {
      try {
        await callServer(`/api/docks/${dock.dockId}/disable`, {
          method: 'POST',
          body: confirm ? { confirm } : {},
        });
      } catch (caught) {
        if (caught instanceof ServerError && caught.status === 409) {
          return setAsking({ dock, open: caught.body as Refusal });
        }
        throw caught;
      }
      setAsking(undefined);
      toast(`${dock.name} is off`);
      await onChanged();
    });

  /** Switched on, but the feature it needs is not. It must still be possible to switch it off. */
  const waiting = (s: DockSwitch) => s.state === 'missing_dependency' && s.enabled === true;

  const groups: [string, (s: DockSwitch) => boolean][] = [
    ['On', (s) => ['on', 'read_only', 'stopped'].includes(s.state) || waiting(s)],
    ['Off', (s) => s.state === 'off' || (s.state === 'missing_dependency' && !s.enabled)],
    ['Waiting for approval', (s) => s.state === 'unapproved'],
  ];

  const close = () => {
    setAsking(undefined);
    setError(undefined);
  };

  const row = (dock: DockSwitch): ReactNode => {
    const missing = dock.state === 'missing_dependency';
    const note =
      missing && dock.missingDocks.length > 0
        ? `Needs ${dock.missingDocks.map(nameOf).join(', ')} turned on first`
        : missing
          ? 'Turn on the feature it needs first'
          : undefined;
    if (['unapproved', 'stopped', 'read_only'].includes(dock.state)) {
      return (
        <>
          <RowText title={dock.name} />
          {dock.state === 'stopped' ? (
            <Chip status="overdue" label="Stopped" />
          ) : dock.state === 'read_only' ? (
            <Chip status="overdue" label="Read-only" />
          ) : (
            <Chip status="queued" label="Waiting" />
          )}
        </>
      );
    }
    const on = dock.state === 'on' || waiting(dock);
    return (
      <Toggle
        className="w-full"
        label={dock.name}
        hint={note}
        checked={on}
        disabled={busy || !online || (missing && !dock.enabled)}
        onChange={() => {
          setError(undefined);
          if (on) setAsking({ dock });
          else turnOn(dock);
        }}
      />
    );
  };

  const open = asking?.open;
  return (
    <Page title="Features">
      {!online && <p role="status">No connection. Features can be switched when it is back.</p>}
      {switches.length === 0 && <p>No features yet.</p>}
      {!asking && <Failure>{error}</Failure>}
      {groups.map(([title, matches]) => {
        const docks = switches.filter(matches);
        if (docks.length === 0) return null;
        return (
          <section key={title} aria-label={title}>
            <h2 className="mb-2 text-title">{title}</h2>
            <ul className={LIST}>
              {docks.map((dock) => (
                <li key={dock.dockId} className={ROW}>
                  {row(dock)}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <p className="text-on-surface-variant">Staff, devices and backup are always on.</p>
      <Sheet
        open={asking !== undefined}
        onClose={close}
        title={`Switch off ${asking?.dock.name ?? ''}?`}
        actions={
          <>
            <Button
              look="danger"
              busy={busy}
              onClick={() => asking && turnOff(asking.dock, asking.open !== undefined)}
            >
              {open ? 'Switch off anyway' : 'Switch off'}
            </Button>
            <Button look="secondary" disabled={busy} onClick={close}>
              Keep on
            </Button>
          </>
        }
      >
        <p>New work stops at once. Past records stay readable.</p>
        {open && (
          <div role="status" className="flex flex-col gap-2">
            {open.openItemsUnreadable && <p>Could not check everything that is still open.</p>}
            {(open.openItems?.length ?? 0) > 0 && (
              <>
                <p className="text-title">
                  Still open: {open.openItemsTotal ?? open.openItems?.length}
                </p>
                <ul aria-label="Still open" className={`${LIST} max-h-60 overflow-y-auto`}>
                  {open.openItems?.map((item) => (
                    <li key={`${item.kind}/${item.id}`} className="px-4 py-2">
                      {item.label}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {(open.affectedDocks?.length ?? 0) > 0 && (
              <p>Also stops: {open.affectedDocks?.map((d) => d.name).join(', ')}.</p>
            )}
          </div>
        )}
        <Failure>{error}</Failure>
      </Sheet>
    </Page>
  );
}
