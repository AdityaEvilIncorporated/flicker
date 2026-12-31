import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Empty } from '@flicker/ui';
import { ChevronRight, QrCode } from 'lucide-react';
import { useState } from 'react';
import { Header, Rows, Stale, useMe, useOnline, Waiting } from './common';
import { PLACES_HREF, QR_PATH, type Place, type Places } from './model';
import { AddPlace, PlaceSheet } from './PlaceSheet';
import { PracticeCode } from './PracticeCode';
import { QrSheet } from './QrSheet';

const GROUPS = [
  ['table', 'Tables'],
  ['room', 'Rooms'],
  ['outdoor', 'Outdoor'],
] as const;

/** `places` is the list, `places/print` the sheet of codes, `places/practice` the code to try out. */
export default function PlacesScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [page = '', tableId] = rest.split('/');
  if (page === 'practice') return <Practice canChange={canChange} tableId={tableId} />;
  return <PlaceList canChange={canChange} canFinish={canFinish} printing={page === 'print'} />;
}

function Practice({ canChange, tableId }: { canChange: boolean; tableId: string | undefined }) {
  const { can } = useSignedIn();
  if (can('docks.manage') && canChange) return <PracticeCode tableId={tableId || undefined} />;
  return (
    <Empty title="Only for the owner or a manager">
      They can show a code here to practise an order with.
    </Empty>
  );
}

function PlaceList({
  canChange,
  canFinish,
  printing,
}: {
  canChange: boolean;
  canFinish: boolean;
  printing: boolean;
}) {
  const { data, error, reload } = useServer<Places>(`${QR_PATH}/places`, { live: true });
  const me = useMe();
  const online = useOnline();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);

  if (!data) return <Waiting what="the places" error={error} reload={() => reload()} />;
  const mayChange = canChange && online;
  const places = data.places.filter((p) => !p.practice);
  // One of Tables is put away there.
  const practice = data.places.filter((p) => p.practice && p.source === 'local');
  if (printing && me.manage && canChange) return <QrSheet places={places} />;
  const chosen: Place | undefined = [...places, ...practice].find((p) => p.placeId === open);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header title="Order places" />
      <Stale error={error} />
      {places.length === 0 && (
        <Empty title="No places yet">
          {data.tablesSource === 'tables_dock'
            ? 'Tables are added in Tables. Add rooms and outdoor spots here.'
            : 'Add the tables, rooms and spots that guests order from.'}
        </Empty>
      )}
      {[
        ...GROUPS.map(([kind, title]) => ({
          title,
          group: places.filter((p) => p.kind === kind),
        })),
        { title: 'Practice', group: practice },
      ].map(({ title, group }) => {
        if (group.length === 0) return null;
        return (
          <section key={title} className="flex flex-col gap-1">
            <h3 className="text-label-lg">{title}</h3>
            <Rows label={title}>
              {group.map((place) => (
                <li key={`${place.source} ${place.placeId}`}>
                  <button
                    type="button"
                    onClick={() => setOpen(place.placeId)}
                    className="flex min-h-touch w-full items-center gap-3 px-3 py-2 text-left"
                  >
                    <span className="min-w-0 grow">
                      {place.name}
                      {place.section !== null && (
                        <span className="text-on-surface-variant">, {place.section}</span>
                      )}
                    </span>
                    {place.source === 'local' && place.sittingId !== null && (
                      <span className="text-label">In use</span>
                    )}
                    <QrCode aria-hidden className="size-5" />
                    <ChevronRight aria-hidden className="size-5" />
                  </button>
                </li>
              ))}
            </Rows>
          </section>
        );
      })}
      {me.manage && canChange && (
        <>
          <Button look="secondary" disabled={!online} onClick={() => setAdding(true)}>
            Add place
          </Button>
          {places.length > 0 && (
            <Button
              disabled={!online}
              onClick={() => (window.location.hash = `${PLACES_HREF}/print`)}
            >
              Print QR codes
            </Button>
          )}
        </>
      )}
      {chosen && (
        <PlaceSheet
          key={chosen.placeId}
          place={chosen}
          me={me}
          mayChange={mayChange}
          mayFree={canFinish && online}
          onClose={() => setOpen(undefined)}
          reload={() => reload()}
        />
      )}
      {adding && (
        <AddPlace
          tables={data.tablesSource === 'local'}
          onClose={() => setAdding(false)}
          reload={() => reload()}
        />
      )}
    </div>
  );
}
