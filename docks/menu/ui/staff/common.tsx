import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useDeviceRecords,
  useOnline,
  useOpenRecords,
  useServer,
  type CallOptions,
} from '@flicker/dock-sdk/ui';
import { Button, Chip, Dialog, ErrorState, Loading, useToast } from '@flicker/ui';
import { ArrowLeft, ChevronRight, CloudOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BodyOf, MenuKind } from '../../offline-bodies';
import { atText, MENU_PATH, type Menu } from './model';
import { withDevice } from './unsent';

export { useOnline };

/** Whether something can be saved now: on the server, or on this device. */
export function useCanSave(): boolean {
  const device = useDevice();
  return useOnline() || device !== undefined;
}

/**
 * The menu, with what this device saved since. Asked again when it changes and when the person comes
 * back, and kept on the device to be read without internet.
 */
export function useMenu() {
  const { data, error, loadedAt, reload } = useServer<{ menu: Menu }>(MENU_PATH, {
    live: true,
    keep: true,
  });
  const records = useDeviceRecords();
  const open = useOpenRecords();
  const menu = useMemo(
    () => (data && records ? withDevice(data.menu, { loadedAt, records, open }) : undefined),
    [data, loadedAt, records, open],
  );
  // Once the server took something that this answer cannot have yet, ask again.
  const sentAt = Math.max(0, ...(records ?? []).map((r) => r.sentAt ?? 0));
  const behind = loadedAt !== undefined && sentAt >= loadedAt;
  useEffect(() => {
    if (behind) reload({ background: true });
  }, [behind, sentAt, reload]);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') reload({ background: true });
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [reload]);
  return { menu, error, loadedAt, reload };
}

export function MenuWaiting({
  error,
  reload,
}: {
  error: ServerError | undefined;
  reload: () => void;
}) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : 'Could not load the menu'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

export function OfflineNote({ loadedAt }: { loadedAt: number | undefined }) {
  const online = useOnline();
  const saves = useDevice() !== undefined;
  return online ? null : (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>
        {saves
          ? 'No internet. Changes are saved on this device and sent later.'
          : 'No internet. You can look, but a change needs a connection.'}
        {loadedAt !== undefined && ` Last updated ${atText(loadedAt)}.`}
      </span>
    </p>
  );
}

/** For the few things that cannot wait on the device. */
export const NeedsInternet = ({ children }: { children: ReactNode }) =>
  useOnline() ? null : <p className="text-caption text-on-surface-variant">{children}</p>;

export const NotSent = () => <Chip status="queued" label="Not sent yet" />;

const REFUSALS: Record<string, string> = {
  name_taken: 'That name is already used.',
  menu_full: 'The menu has no room for more of these.',
  archive_full:
    'Too much is archived to add more. Bring something back from the archive and change that.',
  category_not_empty: 'Move or archive its items first.',
  used_in_combo: 'It is part of a combo. Take it out of the combo first.',
  changed_by_someone: 'Someone else changed this meanwhile. Check it and try again.',
  no_room_for_photos: 'There is no room for more photos.',
  id_used: 'This was already saved. Check the menu.',
  no_tax: 'Its tax is no longer on the menu.',
  no_category: 'Its category is no longer on the menu.',
  bad_part: 'Something in this combo is no longer on the menu, or cannot be part of one.',
  no_photo: 'The photo is no longer there. Add it again.',
  not_on_menu: 'Something here is no longer on the menu.',
  tax_in_use: 'Items still use this tax.',
};

/** For what the screen can see by itself, so that it is said without internet too. */
export const refusalText = (reason: string) => REFUSALS[reason] ?? 'That could not be saved.';

export interface Refusal {
  reason: string;
  message?: string;
}
export const refusalOf = (error: unknown): Refusal | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: Refusal } | undefined)?.refusal
    : undefined;

export function problemText(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal) return refusal.message ?? refusalText(refusal.reason);
  if (error instanceof ServerError && error.code === 'OFFLINE')
    return 'No answer from the server. It may or may not have saved: check before trying again.';
  return error instanceof ServerError ? error.message : 'That could not be saved.';
}

/** How long to wait for the server before a change is kept on the device instead. */
const ANSWER_MS = 8_000;

/** The same change as a record of this device. */
export type Local = {
  [K in MenuKind]: {
    readonly kind: K;
    readonly body: BodyOf<K>;
    /** What it changes is only guessed here, so the server must go by what was shown. */
    readonly guessed?: boolean | undefined;
  };
}[MenuKind];

export interface Saved<T> {
  /** What the server answered. */
  readonly answer: T | undefined;
  /** It is on this device, and not on the server yet. */
  readonly here: boolean;
}
export const savedText = (what: string, { here }: Saved<unknown>) =>
  here ? `${what} on this device. It will be sent.` : what;

/**
 * Sends changes one at a time. The same change tried again carries the same id, so the server
 * saves it once even if the first answer was lost.
 *
 * With `local`, a change that gets no answer is saved on this device under the same id. While others
 * wait there it goes behind them, or it would arrive first.
 */
export function useSave() {
  const toast = useToast();
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const ids = useRef(new Map<string, string>());
  const sending = useRef(false);

  /** `content` tells two files apart: their bytes do not show in the text of the request. */
  async function save<T = unknown>(
    path: string,
    options: CallOptions,
    {
      content = '',
      local,
      onRefused,
    }: { content?: string; local?: Local; onRefused?: (refusal: Refusal) => void } = {},
  ): Promise<Saved<T> | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setBusy(true);
    const body = options.body as { id?: string; targetId?: string } | undefined;
    const about = `menu ${options.method} ${path} ${body?.targetId ?? body?.id ?? ''}`;
    const key = `${path} ${content} ${JSON.stringify(options.body)}`;
    const recordId = options.recordId ?? body?.id ?? ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, recordId);
    const keep = device && local ? { device, ...local } : undefined;
    try {
      let answer: T | undefined;
      let here = keep !== undefined && (keep.guessed === true || !keep.device.online());
      if (keep && !here) here = (await keep.device.records()).some((r) => r.state === 'waiting');
      if (!here) {
        try {
          answer = await callServer<T>(`${MENU_PATH}${path}`, {
            ...options,
            recordId,
            ...(keep ? { timeoutMs: ANSWER_MS } : {}),
          });
        } catch (error) {
          if (!keep || !isNoAnswer(error)) {
            toast(problemText(error), { failed: true, about });
            const refusal = refusalOf(error);
            if (refusal) onRefused?.(refusal);
            return undefined;
          }
          here = true;
        }
      }
      if (here && keep) await keep.device.save(keep.kind, keep.body, recordId);
      ids.current.delete(key);
      toast.worked(about);
      return { answer, here };
    } catch (error) {
      // Neither the server nor this device has it for sure. Trying again is the same change.
      toast(deviceProblem(error), { failed: true, about });
      return undefined;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { save, busy };
}

/**
 * Shown when the record moved on under an open editor. The editor keeps the version it was filled
 * from, so the server refuses to save over the newer one.
 */
export function Stale({ onShow }: { onShow: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <p>Someone else changed this while it was open. What you typed here is not saved.</p>
      <Button look="secondary" onClick={onShow}>
        Show the new values
      </Button>
    </div>
  );
}

/** Back, the page's name, and at most one thing to do. */
export function Header({
  back,
  title,
  action,
}: {
  back?: string;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-touch items-center gap-2">
      {back !== undefined && (
        <a
          href={back}
          aria-label="Back"
          className="-ml-3 grid size-touch shrink-0 place-items-center"
        >
          <ArrowLeft aria-hidden className="size-5" />
        </a>
      )}
      <h2 className="min-w-0 grow truncate text-title">{title}</h2>
      {action}
    </div>
  );
}

export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left';

/** A line that opens something, with what it holds now on the right. */
export function OpenRow({
  label,
  value,
  href,
  onClick,
}: {
  label: ReactNode;
  value?: ReactNode;
  href?: string;
  onClick?: () => void;
}) {
  const inside = (
    <>
      <span className="min-w-0 grow">{label}</span>
      <span className="shrink-0 text-on-surface-variant">{value}</span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
    </>
  );
  return href !== undefined ? (
    <a href={href} className={ROW}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={onClick} className={ROW}>
      {inside}
    </button>
  );
}

export function Confirm({
  open,
  title,
  action,
  busy,
  onYes,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  action: string;
  busy?: boolean;
  onYes: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button look="secondary" onClick={onClose}>
            Keep it
          </Button>
          <Button look="danger" busy={busy ?? false} onClick={onYes}>
            {action}
          </Button>
        </>
      }
    >
      <p>{children}</p>
    </Dialog>
  );
}
