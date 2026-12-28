import { CircleAlert, CircleCheckBig, X } from 'lucide-react';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

type Toast = { id: number; message: string; failed: boolean };
type Show = (message: string, options?: { failed?: boolean }) => void;

const ToastContext = createContext<Show | null>(null);
const ClearContext = createContext<() => void>(() => {});

/** A success leaves by itself. A failure stays until someone has read it. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const dismiss = useCallback(
    (id: number) => setToasts((all) => all.filter((t) => t.id !== id)),
    [],
  );
  const show = useCallback<Show>(
    (message, options) => {
      const id = ++nextId.current;
      const failed = options?.failed ?? false;
      setToasts((all) => [...all.slice(-2), { id, message, failed }]);
      if (!failed) setTimeout(() => dismiss(id), 4000);
    },
    [dismiss],
  );

  const clear = useCallback(() => setToasts([]), []);

  return (
    <ToastContext value={show}>
      <ClearContext value={clear}>
        {children}
        {/* Always in the page, so screen readers hear what is added to it. */}
        <div
          role="status"
          className="pointer-events-none fixed inset-x-4 bottom-20 z-50 flex flex-col items-center gap-2 lg:bottom-6"
        >
          {toasts.map((t) => (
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
      </ClearContext>
    </ToastContext>
  );
}

export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast needs a ToastProvider above it');
  return show;
}

/** For the lock screen, where no message may stay readable. */
export function useClearToasts(): () => void {
  return useContext(ClearContext);
}
