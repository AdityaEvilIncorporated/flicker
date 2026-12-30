import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cx } from './cx';
import { useToastLayer } from './Toast';

export type ModalProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  /** Buttons at the bottom. */
  actions?: ReactNode;
};

/** The browser's own dialog keeps focus inside, closes on Escape and blocks the page behind. */
function Modal(props: ModalProps & { kind: string; backdropCloses?: boolean }) {
  const { open, onClose, title, children, actions, kind, backdropCloses = false } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { addHost } = useToastLayer();
  // A drag that starts inside and ends outside must not close anything.
  const pressedOutside = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // `data-autofocus` marks where typing should go, such as a PIN pad.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (open && ref.current) return addHost(ref.current);
    return undefined;
  }, [open, addHost]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape asks the caller to close, so `open` stays the one record of what is shown.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser can still close by itself, for example on a second Escape.
      // The event arrives late: ignore it if the dialog has been opened again.
      onClose={() => open && !ref.current?.open && onClose()}
      onPointerDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (backdropCloses && pressedOutside.current && e.target === e.currentTarget) onClose();
      }}
      className={cx(
        'max-h-[90dvh] border border-outline-variant bg-surface-bright p-0 text-on-surface shadow-xl',
        kind,
      )}
    >
      {open && (
        <div className="flex min-h-full flex-col gap-4 p-4">
          <div className="flex items-start justify-between gap-3">
            <h2 id={titleId} className="min-w-0 break-words pt-3 text-heading">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-touch shrink-0 place-items-center rounded"
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
          {children}
          {actions && <div className="flex flex-wrap justify-end gap-2">{actions}</div>}
        </div>
      )}
    </dialog>
  );
}

/** A decision that must be taken before going on. */
export function Dialog(props: ModalProps) {
  return <Modal {...props} kind="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-md" />;
}

/** Secondary actions: from the bottom on a phone, a side panel on a wide screen. */
export function Sheet(props: ModalProps) {
  return (
    <Modal
      {...props}
      backdropCloses
      kind="m-0 mt-auto w-full max-w-none rounded-t-xl lg:mt-0 lg:ml-auto lg:h-dvh lg:max-h-none lg:w-96 lg:rounded-none"
    />
  );
}
