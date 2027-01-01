import { FEATURES, whyItWaits } from '@flicker/schemas';
import { Button, Chip, Dialog, Field, Select, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import { Panel, Ready, ReasonButton, Row, Rows } from '../parts';
import type { ListPrice, Me, Release, SetupListPrice } from '../types';
import { startPrice } from '../plan';
import { readPrice, rupees } from '../words';

const RELEASES: { value: Release; label: string }[] = [
  { value: 'soon', label: 'Coming soon' },
  { value: 'beta', label: 'Beta, for chosen pilots' },
  { value: 'live', label: 'Live, can be asked for at sign-up' },
];

function ReleaseChip({ release, stopped }: { release: Release; stopped: boolean }) {
  if (stopped) return <Chip status="overdue" label="Stopped" />;
  if (release === 'live') return <Chip status="ready" label="Live" />;
  if (release === 'beta') return <Chip status="newOrder" label="Beta" />;
  return <Chip status="free" label="Coming soon" />;
}

export function Prices({ me }: { me: Me }) {
  const page = useLoad<{ list: ListPrice[]; setup: SetupListPrice; stopped: string[] }>('prices');
  const [editing, setEditing] = useState<string>();
  const boss = me.level === 'superadmin';
  return (
    <Ready from={page}>
      {({ list, setup, stopped }) => (
        <div className="flex flex-col gap-4">
          <p className="text-on-surface-variant">
            Live features can be asked for at sign-up. Each restaurant gets its own price when you
            approve it. A price here only fills in that form, and never changes a restaurant.
          </p>
          <Panel>
            <Rows>
              {FEATURES.map((f) => {
                const listed = list.find((l) => l.dockId === f.dockId);
                return (
                  <Row
                    key={f.dockId}
                    title={f.name}
                    text={
                      listed?.pricePaise != null && listed.floorPaise !== null
                        ? `Starts at ${rupees(listed.pricePaise)} a month, lowest ${rupees(listed.floorPaise)}`
                        : listed?.release === 'soon'
                          ? whyItWaits(f.dockId)
                          : f.dockId === 'rewards'
                            ? 'Prepaid credit in it waits until a CA or a lawyer has looked at it'
                            : undefined
                    }
                    end={
                      <span className="flex items-center gap-1">
                        <ReleaseChip
                          release={listed?.release ?? 'soon'}
                          stopped={stopped.includes(f.dockId)}
                        />
                        {boss && (
                          <Button
                            look="quiet"
                            aria-label={`Change ${f.name}`}
                            onClick={() => setEditing(f.dockId)}
                          >
                            Change
                          </Button>
                        )}
                      </span>
                    }
                  />
                );
              })}
            </Rows>
          </Panel>
          <Panel>
            <Rows>
              <Row
                title="Setup"
                text={
                  setup
                    ? `Starts at ${rupees(setup.pricePaise)} once, lowest ${rupees(setup.floorPaise)}`
                    : undefined
                }
                end={
                  boss && (
                    <Button
                      look="quiet"
                      aria-label="Change Setup"
                      onClick={() => setEditing(SETUP)}
                    >
                      Change
                    </Button>
                  )
                }
              />
            </Rows>
          </Panel>
          {editing !== undefined && (
            <Edit
              key={editing}
              dockId={editing}
              listed={editing === SETUP ? setup : list.find((l) => l.dockId === editing)}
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

/** In place of a feature's id. */
const SETUP = 'setup';

type EditProps = {
  dockId: string;
  listed: ListPrice | SetupListPrice | undefined;
  stopped: boolean;
  onClose: () => void;
  onSaved: () => void;
};

function Edit({ dockId, listed, stopped, onClose, onSaved }: EditProps) {
  const [price, setPrice] = useState(startPrice(listed?.pricePaise));
  const [floor, setFloor] = useState(startPrice(listed?.floorPaise));
  const [release, setRelease] = useState<Release>(
    listed && 'release' in listed ? listed.release : 'soon',
  );
  const { busy, run } = useChange();
  const toast = useToast();
  const isSetup = dockId === SETUP;
  const name = isSetup ? 'Setup' : (FEATURES.find((f) => f.dockId === dockId)?.name ?? dockId);
  const pricePaise = readPrice(price);
  const floorPaise = readPrice(floor);
  // A feature needs no starting price, so its release can be set by itself.
  const none = !isSetup && price.trim() === '' && floor.trim() === '';
  const right = none || (pricePaise !== null && floorPaise !== null && floorPaise <= pricePaise);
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
            run(`prices/${dockId}`, {
              pricePaise,
              floorPaise,
              ...(isSetup ? {} : { release }),
            }).then(
              () => {
                toast(`${name} saved`);
                onSaved();
              },
              (error: unknown) => toast(wordsFor(error), { failed: true }),
            )
          }
        >
          Save
        </Button>
      }
    >
      <Field
        label={isSetup ? 'Starting price, once' : 'Starting price a month (optional)'}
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
      {!isSetup && (
        <>
          <Select label="Release" value={release} options={RELEASES} onChange={setRelease} />
          {whyItWaits(dockId) && <p className="text-on-surface-variant">{whyItWaits(dockId)}.</p>}
          <div className="border-t border-outline-variant pt-3">
            <ReasonButton
              label={stopped ? 'Start again' : 'Stop for everyone'}
              look={stopped ? 'secondary' : 'danger'}
              path={`features/${dockId}/${stopped ? 'start' : 'stop'}`}
              body={(reason) => ({ reason })}
              done={stopped ? `${name} works again` : `${name} is stopped`}
              onDone={onSaved}
            >
              {stopped
                ? 'It works again at once, for every restaurant that has it switched on.'
                : 'For an emergency. Every restaurant can still read its records, and add nothing, from this moment.'}
            </ReasonButton>
          </div>
        </>
      )}
    </Dialog>
  );
}
