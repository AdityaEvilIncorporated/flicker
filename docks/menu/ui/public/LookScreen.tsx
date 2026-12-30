import { callServer, fileAddress, useServer } from '@flicker/dock-sdk/ui';
import {
  Button,
  cx,
  ErrorState,
  Loading,
  LookCover,
  LookLogo,
  useToast,
  type LookTheme,
} from '@flicker/ui';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { THEMES, type Look } from '../../client/look';
import type { PublicMenu } from '../../client/public-menu';
import { shrinkPhoto } from '../../client/shrink-photo';
import { MENU_PATH } from '../staff/model';
import { priceText } from './prices';

type Saved = Look & { readonly version: number };

const NAMES: Record<LookTheme, string> = { plain: 'Plain', warm: 'Warm', dark: 'Dark' };
/** The dot beside each name: the look's paper and its ink. */
const DOTS: Record<LookTheme, string> = {
  plain: 'bg-[#fafafa] ring-[#0f766e]',
  warm: 'bg-[#fbf6ee] ring-[#9a3412]',
  dark: 'bg-[#101211] ring-[#e7c36a]',
};
/** A logo is shown small, so it is sent small. */
const LOGO_SIDE = 256;

const photo = (id: string) => fileAddress(`${MENU_PATH}/photos/${id}`);

/** The logo, cover photo and colours of the pages diners see, with a look before saving. */
export default function LookScreen() {
  const { data, error, reload } = useServer<Saved>(`${MENU_PATH}/look`);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div className="flex min-h-touch items-center gap-2">
        <a
          href="#/d/menu/public"
          aria-label="Back to Public menu"
          className="grid size-touch shrink-0 place-items-center rounded"
        >
          <ArrowLeft aria-hidden className="size-5" />
        </a>
        <h1 className="text-title">Menu look</h1>
      </div>
      {data ? (
        <Editor key={data.version} saved={data} reload={() => reload()} />
      ) : error ? (
        <ErrorState
          title="Could not load the look"
          action={<Button onClick={() => reload()}>Try again</Button>}
        >
          {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
        </ErrorState>
      ) : (
        <Loading />
      )}
    </div>
  );
}

/** What diners see now, for the preview. A restaurant still being set up may have none. */
function useShownMenu() {
  const [menu, setMenu] = useState<PublicMenu>();
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const { code } = await callServer<{ code: string }>(`${MENU_PATH}/public-code`, {
          method: 'POST',
          body: {},
          quiet: true,
        });
        const res = await fetch(`/api/public/${encodeURIComponent(code)}/docks/menu`, {
          signal: stop.signal,
          cache: 'no-cache',
        });
        if (res.ok) setMenu((await res.json()) as PublicMenu);
      } catch {
        // The preview then shows the pictures and colours alone.
      }
    })();
    return () => stop.abort();
  }, []);
  return menu;
}

function Editor({ saved, reload }: { saved: Saved; reload: () => void }) {
  const toast = useToast();
  const menu = useShownMenu();
  const [theme, setTheme] = useState(saved.theme);
  const [showPhotos, setShowPhotos] = useState(saved.showPhotos);
  const [logoId, setLogo] = useState(saved.logoId);
  const [coverId, setCover] = useState(saved.coverId);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(0);

  const changed =
    theme !== saved.theme ||
    showPhotos !== saved.showPhotos ||
    logoId !== saved.logoId ||
    coverId !== saved.coverId;

  const save = async () => {
    setBusy(true);
    try {
      await callServer(`${MENU_PATH}/look`, {
        method: 'PUT',
        body: { theme, showPhotos, logoId, coverId, version: saved.version },
      });
      toast('Saved');
      reload();
    } catch {
      toast('Not saved. Check the look and try again.', { failed: true });
      reload();
    } finally {
      setBusy(false);
    }
  };

  const items = menu?.categories.flatMap((c) => c.items).slice(0, 2) ?? [];

  return (
    <>
      <div
        data-look={theme}
        aria-label="Preview"
        role="group"
        className="overflow-hidden rounded-md border border-outline-variant bg-surface text-on-surface"
      >
        {coverId && <LookCover small src={photo(coverId)} />}
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-3">
            {logoId && <LookLogo src={photo(logoId)} />}
            <p className="min-w-0 break-words text-title">{menu?.restaurant ?? 'Your menu'}</p>
          </div>
          {items.length > 0 && (
            <ul className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
              {items.map((item) => (
                <li key={item.id} className="flex justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 break-words font-semibold">{item.name}</span>
                  <span className="shrink-0 text-label-lg">{priceText(item)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div role="group" aria-label="Colours" className="grid grid-cols-3 gap-2">
        {THEMES.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={theme === t}
            onClick={() => setTheme(t)}
            className={cx(
              'flex min-h-touch items-center justify-center gap-2 rounded border text-label-lg',
              theme === t
                ? 'border-primary bg-primary-container text-on-primary-container'
                : 'border-outline-variant bg-surface-bright',
            )}
          >
            <span aria-hidden className={cx('size-3 rounded-full ring-4 ring-inset', DOTS[t])} />
            {NAMES[t]}
          </button>
        ))}
      </div>

      <div className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright">
        <Picture label="Cover photo" id={coverId} set={setCover} sending={setSending} />
        <Picture label="Logo" id={logoId} set={setLogo} sending={setSending} longest={LOGO_SIDE} />
        <label className="flex min-h-touch items-center justify-between gap-3 px-3 py-3">
          Dish photos
          <input
            type="checkbox"
            role="switch"
            checked={showPhotos}
            onChange={(e) => setShowPhotos(e.target.checked)}
            className="size-5 accent-primary"
          />
        </label>
      </div>

      <Button block busy={busy} disabled={!changed || sending > 0} onClick={() => void save()}>
        Save
      </Button>
    </>
  );
}

function Picture({
  label,
  id,
  set,
  sending,
  longest,
}: {
  label: string;
  id: string | null;
  set: (id: string | null) => void;
  sending: (more: (n: number) => number) => void;
  longest?: number;
}) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const add = async (picked: File | undefined) => {
    if (!picked) return;
    setBusy(true);
    sending((n) => n + 1);
    try {
      const small = await shrinkPhoto(picked, longest);
      const done = await callServer<{ id: string }>(`${MENU_PATH}/photos`, {
        method: 'POST',
        body: small,
      });
      set(done.id);
    } catch {
      toast('That picture could not be added. Try again, or try another.', { failed: true });
    } finally {
      setBusy(false);
      sending((n) => n - 1);
    }
  };

  return (
    <div className="flex min-h-touch items-center gap-2 px-3 py-2">
      <span className="grow">{label}</span>
      {id && (
        <Button look="quiet" onClick={() => set(null)} aria-label={`Remove ${label}`}>
          Remove
        </Button>
      )}
      <Button
        look="quiet"
        busy={busy}
        onClick={() => file.current?.click()}
        aria-label={`${id ? 'Change' : 'Add'} ${label}`}
      >
        {id ? 'Change' : 'Add'}
      </Button>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        aria-label={`${label} file`}
        onChange={(e) => {
          void add(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
