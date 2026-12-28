import { FEATURES } from '@flicker/schemas';
import { Button, Chip, Dialog, Field, Select, Table, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { Ready, ReasonButton } from '../parts';
import type { ListPrice, Me, Release } from '../types';
import { plainRupees, readPrice, rupees } from '../words';

const RELEASES: { value: Release; label: string }[] = [
  { value: 'soon', label: 'Coming soon' },
  { value: 'beta', label: 'Beta, for chosen pilots' },
  { value: 'live', label: 'Live, sold to everyone' },
];

function ReleaseChip({ release, stopped }: { release: Release; stopped: boolean }) {
  if (stopped) return <Chip status="overdue" label="Stopped" />;
  if (release === 'live') return <Chip status="ready" label="Live" />;
  if (release === 'beta') return <Chip status="newOrder" label="Beta" />;
  return <Chip status="free" label="Coming soon" />;
}

export function Prices({ me }: { me: Me }) {
  const page = useLoad<{ list: ListPrice[]; stopped: string[] }>('prices');
  const [editing, setEditing] = useState<string>();
  const boss = me.level === 'superadmin';
  return (
    <Ready from={page}>
      {({ list, stopped }) => (
        <div className="flex flex-col gap-4">
          <p className="text-on-surface-variant">
            For new restaurants. A change here never changes a restaurant that has its price.
          </p>
          <Table
            caption="Price list"
            rows={[...FEATURES]}
            rowKey={(f) => f.dockId}
            columns={[
              { head: 'Feature', cell: (f) => <span className="text-label-lg">{f.name}</span> },
              {
                head: 'A month',
                numeric: true,
                cell: (f) => {
                  const listed = list.find((l) => l.dockId === f.dockId);
                  return listed ? rupees(listed.pricePaise) : 'Not set';
                },
              },
              {
                head: 'Lowest',
                numeric: true,
                cell: (f) => {
                  const listed = list.find((l) => l.dockId === f.dockId);
                  return listed ? rupees(listed.floorPaise) : '';
                },
              },
              {
                head: 'Release',
                cell: (f) => (
                  <ReleaseChip
                    release={list.find((l) => l.dockId === f.dockId)?.release ?? 'soon'}
                    stopped={stopped.includes(f.dockId)}
                  />
                ),
              },
              ...(boss
                ? [
                    {
                      head: 'Change',
                      hideHead: true,
                      cell: (f: (typeof FEATURES)[number]) => (
                        <Button
                          look="quiet"
                          aria-label={`Change ${f.name}`}
                          onClick={() => setEditing(f.dockId)}
                        >
                          Change
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {editing !== undefined && (
            <Edit
              key={editing}
              dockId={editing}
              listed={list.find((l) => l.dockId === editing)}
              stopped={stopped.includes(editing)}
              onClose={() => setEditing(undefined)}
              onSaved={() => {
                setEditing(undefined);
                page.reload();
              }}
            />
          )}
        </div>
      )}
    </Ready>
  );
}

type EditProps = {
  dockId: string;
  listed: ListPrice | undefined;
  stopped: boolean;
  onClose: () => void;
  onSaved: () => void;
};

function Edit({ dockId, listed, stopped, onClose, onSaved }: EditProps) {
  const [price, setPrice] = useState(listed ? plainRupees(listed.pricePaise) : '');
  const [floor, setFloor] = useState(listed ? plainRupees(listed.floorPaise) : '');
  const [release, setRelease] = useState<Release>(listed?.release ?? 'soon');
  const { busy, run } = useChange();
  const toast = useToast();
  const name = FEATURES.find((f) => f.dockId === dockId)?.name ?? dockId;
  const pricePaise = readPrice(price);
  const floorPaise = readPrice(floor);
  const right = pricePaise !== null && floorPaise !== null && floorPaise <= pricePaise;
  return (
    <Dialog
      open
      onClose={onClose}
      title={name}
      actions={
        <Button
          busy={busy}
          disabled={!right}
          onClick={() =>
            run(`prices/${dockId}`, { pricePaise, floorPaise, release }).then(
              () => {
                toast(`${name} saved`);
                onSaved();
              },
              (error: unknown) => toast(wordsFor(error), { failed: true }),
            )
          }
        >
          Save price
        </Button>
      }
    >
      <Field
        label="Price a month"
        prefix="₹"
        inputMode="decimal"
        data-autofocus
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label="Lowest price an admin may give"
        prefix="₹"
        inputMode="decimal"
        value={floor}
        error={
          pricePaise !== null && floorPaise !== null && floorPaise > pricePaise
            ? 'This is above the price'
            : undefined
        }
        onChange={(e) => setFloor(e.target.value)}
      />
      <Select label="Release" value={release} options={RELEASES} onChange={setRelease} />
      <div className="border-t border-outline-variant pt-3">
        <ReasonButton
          label={stopped ? 'Start again' : 'Stop for everyone'}
          look={stopped ? 'secondary' : 'danger'}
          path={`features/${dockId}/stop`}
          body={(reason) => ({ stopped: !stopped, reason })}
          done={stopped ? `${name} works again` : `${name} is stopped`}
          onDone={onSaved}
        >
          {stopped
            ? 'It works again at once, for every restaurant that has it switched on.'
            : 'For an emergency. Every restaurant can still read its records, and add nothing, from this moment.'}
        </ReasonButton>
      </div>
    </Dialog>
  );
}
