import { CircleAlert, CircleCheckBig, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { addToast, onScreen, withoutFailed, type Toast } from './toasts';

interface Show {
  /** `about` names what was tried: a later message about the same thing replaces this one. */
  (message: string, options?: { failed?: boolean; about?: string }): void;
  /** What was tried has worked, with nothing to say about it: its failure goes away. */
  worked: (about: string) => void;
}

type Layer = {
  /** An open dialog shows the messages, or they would sit behind it, out of reach. */
  addHost: (host: HTMLElement) => () => void;
  /** While locked nothing is shown. Failures are still there after unlocking. */
  hide: () => () => void;
};

const ToastContext = createContext<Show | null>(null);
const LayerContext = createContext<Layer>({ addHost: () => () => {}, hide: () => () => {} });

/**
 * A success leaves by itself. A failure stays until someone dismisses it, another screen opens, or
 * what failed has worked.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [hosts, setHosts] = useState<HTMLElement[]>([]);
  const [hidden, setHidden] = useState(0);
  const nextId = useRef(0);
  const dismiss = useCallback(
    (id: number) => setToasts((all) => all.filter((t) => t.id !== id)),
    [],
  );
  const show = useMemo<Show>(
    () =>
      Object.assign(
        (message: string, options?: { failed?: boolean; about?: string }) => {
          const id = ++nextId.current;
          const failed = options?.failed ?? false;
          const at = window.location.href;
          setToasts((all) => addToast(all, { id, message, failed, about: options?.about, at }));
          if (!failed) setTimeout(() => dismiss(id), 4000);
        },
        { worked: (about: string) => setToasts((all) => withoutFailed(all, about)) },
      ),
    [dismiss],
  );
  useEffect(() => {
    // Comparing addresses keeps a failure that was raised on the way to the screen it is about.
    const moved = () => setToasts((all) => onScreen(all, window.location.href));
    window.addEventListener('hashchange', moved);
    return () => window.removeEventListener('hashchange', moved);
  }, []);
  const layer = useMemo<Layer>(
    () => ({
      addHost: (host) => {
        setHosts((all) => [...all, host]);
        return () => setHosts((all) => all.filter((h) => h !== host));
      },
      hide: () => {
        setHidden((n) => n + 1);
        return () => setHidden((n) => n - 1);
      },
    }),
    [],
  );

  // Always in the page, so screen readers hear what is added to it.
  const region = (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-4 bottom-20 z-50 flex flex-col items-center gap-2 lg:bottom-6 print:hidden"
    >
      {!hidden &&
        toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex w-full max-w-sm items-center gap-2 rounded-md bg-inverse-surface py-1 pr-1 pl-4 text-inverse-on-surface shadow-lg"
          >
            {t.failed ? (
              <CircleAlert aria-label="Failed" className="size-5 shrink-0" />
            ) : (
              <CircleCheckBig aria-label="Done" className="size-5 shrink-0" />
            )}
            <span className="grow py-2 text-label-lg">{t.message}</span>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss"
              className="grid size-touch shrink-0 place-items-center rounded"
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
        ))}
    </div>
  );
  const host = hosts.at(-1);

  return (
    <ToastContext value={show}>
      <LayerContext value={layer}>
        {children}
        {host ? createPortal(region, host) : region}
      </LayerContext>
    </ToastContext>
  );
}

export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast needs a ToastProvider above it');
  return show;
}

export function useToastLayer(): Layer {
  return useContext(LayerContext);
}
