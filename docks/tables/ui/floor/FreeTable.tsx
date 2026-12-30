import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, Field, PinPad, Select } from '@flicker/ui';
import { BrushCleaning, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Header, StateChip, useSave, type Refusal } from './common';
import { FLOOR_HREF, refsOf, rupees, sittingsOf, tableNames } from './model';
import type { CardProps } from './TableCard';

const REASONS = [
  { value: '', label: 'Choose a reason' },
  { value: 'left_without_paying', label: 'Left without paying' },
  { value: 'complimentary', label: 'On the house' },
  { value: 'mistake', label: 'Entered by mistake' },
  { value: 'other', label: 'Something else' },
] as const;
type Reason = (typeof REASONS)[number]['value'];

/** Frees a paid table. With something unpaid, only a manager closes it, with a reason. */
export function FreeTable({ party, me, online, canSave, reload }: CardProps) {
  const { save, busy } = useSave(reload);
  const back = `${FLOOR_HREF}/table/${party.sittingId}`;
  const [unserved, setUnserved] = useState(false);
  /** What the server said is unpaid. `null` paise: only a mark says so. */
  const [unpaid, setUnpaid] = useState<{ paise: number | null }>();
  const [closing, setClosing] = useState(false);
  const name = tableNames(party);

  const refused = (refusal: Refusal) => {
    if (refusal.reason === 'unpaid' || refusal.reason === 'owed_changed') {
      setUnpaid({ paise: refusal.owedPaise ?? null });
      return refusal.reason === 'unpaid';
    }
    if (refusal.reason === 'not_served') {
      // Paid meanwhile: leave the closing page, so that the question shows.
      setClosing(false);
      setUnpaid(undefined);
      setUnserved(true);
      return true;
    }
    return false;
  };

  /** `paid`: their bill was only marked by hand, and the waiter says that they paid it. */
  async function free({ unservedOk = false, paid = false } = {}) {
    const { sittingId } = party;
    const done = await save(
      {
        path: `/sittings/${sittingId}/free`,
        body: unservedOk ? { unservedOk } : {},
        once: true,
        offline: {
          kind: 'tables.sitting.free',
          body: { sittingId, sittings: sittingsOf(party), tables: refsOf(party), unservedOk, paid },
        },
      },
      refused,
    );
    if (done) window.location.hash = FLOOR_HREF;
  }

  /** Never saved on a device: a manager's PIN is checked by the server. */
  async function closeUnpaid(details: Details, failed?: (text: string) => void) {
    const body = { unpaid: { owedPaise: unpaid?.paise ?? null, ...details } };
    const change = { path: `/sittings/${party.sittingId}/free`, body, once: true };
    const done = await save(failed ? { ...change, failed } : change, refused);
    if (done) window.location.hash = FLOOR_HREF;
  }

  if (closing && unpaid) {
    return (
      <CloseUnpaid
        party={party}
        paise={unpaid.paise}
        owner={me.kind === 'owner'}
        busy={busy}
        online={online}
        onBack={() => setClosing(false)}
        onClose={closeUnpaid}
      />
    );
  }

  if ((!online || party.unsent) && canSave)
    return <FreeOffline {...{ party, busy, back, onFree: free }} />;

  return (
    <section className="flex flex-col gap-3">
      <Header back={back} title={`Free ${name}`}>
        <StateChip state={party.state} />
      </Header>
      {unpaid ? (
        <>
          <Warning>
            {unpaid.paise === null
              ? 'The bill is marked due and not paid.'
              : `${rupees(unpaid.paise)} is not paid.`}{' '}
            Take the payment first. Only a manager can close it unpaid.
          </Warning>
          <a
            href={back}
            className="flex min-h-touch items-center justify-center rounded bg-primary text-label-lg text-on-primary"
          >
            Back to the table
          </a>
          <Button look="secondary" onClick={() => setClosing(true)}>
            Close unpaid (manager)
          </Button>
        </>
      ) : unserved ? (
        <>
          <Warning>Something they paid for has not been served. Free the table anyway?</Warning>
          <Button busy={busy} disabled={!online} onClick={() => void free({ unservedOk: true })}>
            Free anyway
          </Button>
        </>
      ) : (
        <>
          <p>Is {name} empty and ready for the next guests?</p>
          <Button
            busy={busy}
            disabled={!online}
            icon={<BrushCleaning aria-hidden className="size-5" />}
            onClick={() => void free({})}
          >
            Mark free
          </Button>
        </>
      )}
    </section>
  );
}

/**
 * The server is not there to say what is unpaid, so the waiter is asked, with what was known last.
 * It checks when this arrives, and keeps the table for a manager if something is still unpaid.
 */
function FreeOffline({
  party,
  busy,
  back,
  onFree,
}: {
  party: CardProps['party'];
  busy: boolean;
  back: string;
  onFree: (how: { unservedOk: boolean; paid: boolean }) => Promise<void>;
}) {
  const name = tableNames(party);
  const marked = party.owedPaise === null && party.bill === 'due';
  const owed = party.owedPaise !== null || marked;
  const unserved = party.notServed > 0;
  return (
    <section className="flex flex-col gap-3">
      <Header back={back} title={`Free ${name}`}>
        <StateChip state={party.state} />
      </Header>
      {owed && (
        <Warning>
          {marked ? 'The bill was' : `${rupees(party.owedPaise ?? 0)} was`} not paid when this was
          last updated. Free the table only if they have paid since.
        </Warning>
      )}
      {unserved && <Warning>Something they ordered had not been served.</Warning>}
      {!owed && !unserved && <p>Is {name} empty and ready for the next guests?</p>}
      <p className="text-on-surface-variant">
        Saved on this device and checked when the internet is back. If something is unpaid then, a
        manager is asked.
      </p>
      <Button
        busy={busy}
        icon={<BrushCleaning aria-hidden className="size-5" />}
        onClick={() => void onFree({ unservedOk: unserved, paid: marked })}
      >
        {owed ? 'They paid, mark free' : unserved ? 'Free anyway' : 'Mark free'}
      </Button>
    </section>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="flex gap-2 rounded-md bg-error-container p-3 text-on-error-container"
    >
      <TriangleAlert aria-hidden className="size-5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

interface Details {
  reason: Reason;
  note: string | null;
  approvalId: string | null;
}

function CloseUnpaid({
  party,
  paise,
  owner,
  busy,
  online,
  onBack,
  onClose,
}: {
  party: CardProps['party'];
  paise: number | null;
  /** Signed in by email: there is no PIN to ask for. */
  owner: boolean;
  busy: boolean;
  online: boolean;
  onBack: () => void;
  onClose: (details: Details, failed?: (text: string) => void) => Promise<void>;
}) {
  const [reason, setReason] = useState<Reason>('');
  const [note, setNote] = useState('');
  const ready = reason !== '' && (reason !== 'other' || note.trim() !== '');
  const details = (approvalId: string | null): Details => ({
    reason,
    note: note.trim() || null,
    approvalId,
  });

  return (
    <section className="flex flex-col gap-3">
      <Header title={`Close ${tableNames(party)} unpaid`} />
      <Warning>
        {paise === null ? 'The bill is' : `${rupees(paise)} is`} not paid. Closing is written in the
        activity log.
      </Warning>
      <Select label="Reason" value={reason} options={REASONS} onChange={setReason} />
      <Field
        label={reason === 'other' ? 'Why' : 'Note (optional)'}
        value={note}
        maxLength={300}
        onChange={(e) => setNote(e.target.value)}
      />
      {owner ? (
        <Button
          look="danger"
          busy={busy}
          disabled={!ready || !online}
          onClick={() => void onClose(details(null))}
        >
          Close unpaid
        </Button>
      ) : ready ? (
        <ManagerPin
          sittingId={party.sittingId}
          paise={paise}
          busy={busy || !online}
          onApproved={(approvalId, failed) => onClose(details(approvalId), failed)}
        />
      ) : (
        <p className="text-on-surface-variant">Choose a reason, then a manager enters their PIN.</p>
      )}
      <Button look="secondary" onClick={onBack}>
        Keep it open
      </Button>
    </section>
  );
}

const PIN_PROBLEMS: Record<string, string> = {
  PIN_INCORRECT: 'That PIN is not right.',
  OFFLINE: 'No connection. Try again.',
};

function ManagerPin({
  sittingId,
  paise,
  busy,
  onApproved,
}: {
  sittingId: string;
  paise: number | null;
  busy: boolean;
  onApproved: (approvalId: string, failed: (text: string) => void) => Promise<void>;
}) {
  const {
    data,
    error: failed,
    reload,
  } = useServer<{ staff: { id: string; name: string; role: string }[] }>('/api/device');
  const managers = data?.staff.filter((s) => s.role === 'owner' || s.role === 'manager') ?? [];
  const [who, setWho] = useState('');
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const chosen = who || managers[0]?.id;

  async function approve(pin: string) {
    if (!chosen) return;
    setChecking(true);
    setError(undefined);
    const id = crypto.randomUUID();
    try {
      await callServer('/api/approvals', {
        method: 'POST',
        body: {
          id,
          staffId: chosen,
          pin,
          action: 'tables.close_unpaid',
          recordId: sittingId,
          ...(paise === null ? {} : { amountPaise: paise }),
        },
      });
      await onApproved(id, setError);
    } catch (e) {
      // On the pad only: a message over the page would cover the key that sends the PIN.
      setError(
        e instanceof ServerError ? (PIN_PROBLEMS[e.code] ?? e.message) : 'Could not check the PIN.',
      );
    } finally {
      setChecking(false);
    }
  }

  if (!data && failed) {
    return (
      <Button look="secondary" onClick={() => reload()}>
        Could not load the managers. Try again
      </Button>
    );
  }
  if (!data) return <p className="text-on-surface-variant">Loading the managers…</p>;
  return (
    <div className="flex flex-col gap-3">
      <Select
        label="Manager"
        value={chosen ?? ''}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={setWho}
      />
      <PinPad onSubmit={(pin) => void approve(pin)} error={error} disabled={checking || busy} />
    </div>
  );
}
