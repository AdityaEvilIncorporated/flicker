import { callServer } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading, QrDisplay } from '@flicker/ui';
import { Printer } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Header } from './common';
import { tableLink } from './link';
import { PLACES_HREF, QR_PATH, type Code, type Place } from './model';

/** Two across and three down fit one A4 page with room for scissors. */
const PER_PAGE = 6;
/** The server makes codes for at most this many places at a time. */
const AT_ONCE = 200;

async function codesFor(placeIds: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let from = 0; from < placeIds.length; from += AT_ONCE) {
    const { codes } = await callServer<{ codes: Code[] }>(`${QR_PATH}/places/codes`, {
      method: 'POST',
      body: { placeIds: placeIds.slice(from, from + AT_ONCE) },
    });
    for (const code of codes) if (code.placeId !== null) found.set(code.placeId, code.code);
  }
  return found;
}

export function QrSheet({ places }: { places: readonly Place[] }) {
  const [sheet, setSheet] = useState<{ codes: Map<string, string>; restaurant: string }>();
  const [failed, setFailed] = useState(false);
  const ids = places.map((p) => p.placeId).join();

  const load = useCallback(() => {
    setFailed(false);
    (async () => {
      const codes = await codesFor(ids.split(','));
      // The name diners will see, from the same place their phones ask.
      const [first] = codes.values();
      const open = await callServer<{ restaurant: { name: string } }>(`/api/public/${first}`);
      setSheet({ codes, restaurant: open.restaurant.name });
    })().catch(() => setFailed(true));
  }, [ids]);
  useEffect(load, [load]);

  const pages: Place[][] = [];
  for (let from = 0; from < places.length; from += PER_PAGE) {
    pages.push(places.slice(from, from + PER_PAGE));
  }

  return (
    <div className="flex flex-col gap-3">
      <Header back={PLACES_HREF} title={`QR codes (${places.length})`}>
        <Button
          icon={<Printer aria-hidden className="size-5" />}
          disabled={!sheet}
          onClick={() => window.print()}
        >
          Print A4
        </Button>
      </Header>
      {failed ? (
        <ErrorState
          title="Could not get the codes"
          action={<Button onClick={load}>Try again</Button>}
        >
          Check the internet, then try again.
        </ErrorState>
      ) : !sheet ? (
        <Loading />
      ) : (
        <div id="qr-sheet" className="flex flex-col gap-4 print:gap-0">
          {pages.map((page, i) => (
            <ul
              key={i}
              className="grid grid-cols-2 gap-2 sm:gap-3 print:break-after-page print:grid-cols-2 print:gap-[4mm] print:last:break-after-auto"
            >
              {page.map((place) => (
                <li
                  key={`${place.source} ${place.placeId}`}
                  className="flex break-inside-avoid flex-col items-center gap-1 rounded-md border border-outline-variant bg-white p-2 text-center text-black print:h-[86mm] print:justify-center"
                >
                  <span className="text-label">{sheet.restaurant}</span>
                  <span className="text-title">
                    {place.name}
                    {place.section !== null && `, ${place.section}`}
                  </span>
                  <div className="w-full max-w-40 print:w-[52mm] print:max-w-none [&_figure]:border-0 [&_figure]:p-0">
                    <QrDisplay
                      value={tableLink(window.location, sheet.codes.get(place.placeId) ?? '')}
                      label={`Code of ${place.name}`}
                    />
                  </div>
                  <span className="text-caption">Scan to see the menu and order</span>
                </li>
              ))}
            </ul>
          ))}
        </div>
      )}
    </div>
  );
}
