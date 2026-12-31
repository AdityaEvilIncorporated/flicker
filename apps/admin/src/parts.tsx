import {
  Button,
  Chip,
  cx,
  Dialog,
  ErrorState,
  Loading,
  TextArea,
  useToast,
  type ButtonProps,
} from '@flicker/ui';
import { ArrowLeft } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useChange, wordsFor, type Loaded } from './api';
import type { Legal, RestaurantRow } from './types';

/** Shows a page once its data is there. */
export function Ready<T>({
  from,
  children,
}: {
  from: Loaded<T>;
  children: (data: T) => ReactNode;
}) {
  if (from.data !== undefined) return children(from.data);
  if (from.error === undefined) return <Loading onRetry={from.reload} />;
  return (
    <ErrorState
      title="Could not load this"
      action={<Button onClick={from.reload}>Try again</Button>}
    >
      {wordsFor(from.error)}
    </ErrorState>
  );
}

export function Panel({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-md border border-outline-variant bg-surface-bright p-4">
      {title && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-title">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={`#/${to}`}
      className="inline-flex min-h-touch items-center gap-2 self-start pr-3 text-label-lg text-primary"
    >
      <ArrowLeft aria-hidden className="size-5" />
      {children}
    </a>
  );
}

/** Things with a name and one line below it. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-outline-variant">{children}</ul>;
}
export function Row({ title, text, end }: { title: ReactNode; text?: ReactNode; end?: ReactNode }) {
  return (
    <li className="flex min-h-touch flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-label-lg wrap-anywhere">{title}</p>
        {text && <p className="text-caption wrap-anywhere text-on-surface-variant">{text}</p>}
      </div>
      {end}
    </li>
  );
}

/** A link in words, where the page is a plain list. */
export const LINK =
  'inline-flex min-h-touch min-w-touch items-center justify-end text-label-lg underline underline-offset-4';

export const LINK_BUTTON =
  'inline-flex min-h-touch items-center rounded border border-outline bg-surface-bright px-4 text-label-lg';

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4">
      {items.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-caption text-on-surface-variant">{name}</dt>
          <dd className="text-label-lg wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LegalFacts({ legal }: { legal: Legal }) {
  if (legal === null) return <p>The owner has not given these yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      <Facts
        items={[
          ['Legal name', legal.legalName],
          ['Address', legal.address],
          ['GSTIN', legal.gstin ?? 'Not registered'],
          ['FSSAI number', legal.fssai],
        ]}
      />
      <p className="text-caption text-on-surface-variant">
        Only the form of the numbers is checked, not who they belong to.
      </p>
    </div>
  );
}

export function StatusChip({
  status,
  onTrial,
}: Pick<RestaurantRow, 'status'> & { onTrial?: boolean }) {
  if (status === 'suspended') return <Chip status="overdue" label="Suspended" />;
  if (status === 'closed') return <Chip status="paid" label="Declined" />;
  if (status === 'pending') return <Chip status="free" label="Waiting" />;
  return onTrial ? (
    <Chip status="newOrder" label="On trial" />
  ) : (
    <Chip status="ready" label="Active" />
  );
}

export type ReasonButtonProps = {
  /** On the button and as the title of the dialog. */
  label: string;
  look?: ButtonProps['look'];
  /** Shown as underlined words. The dialog's own button keeps its look. */
  asLink?: boolean;
  /** On the dialog's own button, when shorter. */
  action?: string;
  /** After "At least 5 letters". */
  hint?: string;
  field?: string;
  /** What happens, before anything is typed. */
  children: ReactNode;
  path: string;
  body: (typed: string) => object;
  done: string;
  onDone: (changeId: string) => void;
};

/** A button that asks why, and sends it. */
export function ReasonButton(props: ReasonButtonProps) {
  const { label, look = 'secondary', field = 'Reason', children, path, body, done, onDone } = props;
  const { action = label, hint, asLink = false } = props;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const { busy, run } = useChange();
  const toast = useToast();
  const close = () => setOpen(false);
  return (
    <>
      {asLink ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cx(LINK, look === 'danger' && 'text-error')}
        >
          {label}
        </button>
      ) : (
        <Button look={look} onClick={() => setOpen(true)}>
          {label}
        </Button>
      )}
      <Dialog
        open={open}
        onClose={close}
        title={label}
        actions={
          <>
            <Button look="secondary" onClick={close}>
              Cancel
            </Button>
            <Button
              look={look === 'danger' ? 'danger' : 'primary'}
              busy={busy}
              disabled={typed.trim().length < 5}
              onClick={() =>
                run(path, body(typed.trim())).then(
                  (id) => {
                    close();
                    setTyped('');
                    toast(done);
                    onDone(id);
                  },
                  (error: unknown) => toast(wordsFor(error), { failed: true }),
                )
              }
            >
              {action}
            </Button>
          </>
        }
      >
        <p>{children}</p>
        <TextArea
          label={field}
          hint={hint ? `At least 5 letters. ${hint}` : 'At least 5 letters'}
          maxLength={500}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </Dialog>
    </>
  );
}
