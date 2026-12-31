import { DockSlot } from '@flicker/dock-sdk/ui';
import { Button, cx, Empty, Field, PracticeNote, Sheet } from '@flicker/ui';
import {
  ArrowLeftRight,
  BrushCleaning,
  ChevronDown,
  Merge,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { kindText } from '../guests/model';
import { ReportProblem } from '../guests/ReportProblem';
import { Header, StateChip, useSave } from './common';
import { FreeTable } from './FreeTable';
import { JoinTables, moveTo, MoveTable } from './MoveMerge';
import {
  callText,
  FLOOR_HREF,
  guestsText,
  refsOf,
  rupees,
  since,
  sittingsOf,
  tableNames,
  type Floor,
  type Sitting,
} from './model';

export interface Me {
  kind: 'staff' | 'owner' | undefined;
  serve: boolean;
}

export interface CardProps {
  floor: Floor;
  party: Sitting;
  now: number;
  /** False while the dock is off, stopped or read-only. */
  canChange: boolean;
  /** Also true while it is read-only: the party can be moved, paid and freed. */
  canFinish: boolean;
  online: boolean;
  /** Also true without internet on a device that keeps what is done there. */
  canSave: boolean;
  me: Me;
  reload: () => void;
}

export function TableCard({
  floor,
  sittingId,
  step,
  ...rest
}: Omit<CardProps, 'party'> & { sittingId: string; step: string }) {
  const party = floor.sittings.find((s) => s.sittingId === sittingId);
  if (!party) {
    const joined = floor.sittings.find((s) => s.mergedSittingIds.includes(sittingId));
    return (
      <Empty
        title={joined ? `They joined ${tableNames(joined)}` : 'This table has been freed'}
        action={
          <a
            href={joined ? `${FLOOR_HREF}/table/${joined.sittingId}` : FLOOR_HREF}
            className="min-h-touch content-center text-label-lg text-primary"
          >
            {joined ? 'Open it' : 'Back to the floor'}
          </a>
        }
      />
    );
  }
  const props = { floor, party, ...rest };
  if (step === 'problem' && rest.canChange) return <ReportProblem {...props} />;
  // Without the internet these stay, with what was typed, and their buttons wait.
  if (rest.me.serve && rest.canFinish) {
    if (step === 'move') return <MoveTable {...props} />;
    if (step === 'join') return <JoinTables {...props} />;
    if (step === 'free') return <FreeTable {...props} />;
  }
  return <Card {...props} />;
}

function Card({ floor, party, now, canChange, canFinish, online, canSave, me, reload }: CardProps) {
  const { save, busy } = useSave(reload);
  const [counting, setCounting] = useState(false);
  const mayServe = canFinish && canSave && me.serve;
  /** The rest is not kept on a device, and the server must know the party first. */
  const connected = online && party.unsent !== true;
  const path = `/sittings/${party.sittingId}`;
  const href = `${FLOOR_HREF}/table/${party.sittingId}`;
  const tableId = party.tables[0]?.tableId ?? '';
  /** Said here, not over a button. */
  const [refused, setRefused] = useState<string>();
  const mark = (bill: Sitting['bill']) => {
    setRefused(undefined);
    void save({ path: `${path}/bill`, method: 'PUT', body: { bill }, failed: setRefused });
  };
  const extra = party.tables.slice(1);

  return (
    <section aria-label={`Table ${tableNames(party)}`} className="flex flex-col gap-3">
      <Header back={FLOOR_HREF} title={`Table ${tableNames(party)}`}>
        <StateChip state={party.state} />
      </Header>
      {party.practice && <PracticeNote>Not real guests, and never counted.</PracticeNote>}

      <div className="flex justify-between gap-3 rounded-md border border-outline-variant bg-surface-bright p-3">
        <div>
          <p className="text-caption text-on-surface-variant">To pay, before any added tax</p>
          <p className="text-heading">
            {party.owedPaise !== null
              ? rupees(party.owedPaise)
              : party.bill === 'due'
                ? 'Bill due'
                : 'Nothing'}
          </p>
        </div>
        <div className="text-right">
          <p className="text-caption text-on-surface-variant">
            {party.guests === null ? 'Seated' : guestsText(party.guests)}
          </p>
          <p>
            {since(party.startedAt, now)}
            {party.handlerName ? ` · ${party.handlerName}` : ''}
          </p>
        </div>
      </div>

      {(party.unsent || (party.notes?.length ?? 0) > 0) && (
        <div role="status" className="rounded-md border border-secondary p-3">
          {party.unsent && <p>Not sent yet. It is only on this device.</p>}
          {party.notes?.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}

      {(party.calls.length > 0 || party.issues.length > 0) && (
        <ul
          aria-label="Waiting for someone"
          className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright"
        >
          {party.calls.map((c) => (
            <li key={c.callId} className="flex justify-between gap-2 p-3">
              <span>
                {callText(c.reason)}
                {c.takenByStaffId !== null && ' (someone is on it)'}
              </span>
              <span className="text-on-surface-variant">{since(c.openedAt, now)}</span>
            </li>
          ))}
          {party.issues.map((i) => (
            <li key={i.issueId} className="flex items-center justify-between gap-2 p-3">
              <span className="min-w-0 grow">Problem: {i.note ?? kindText(i.kind)}</span>
              <span className="text-on-surface-variant">{since(i.reportedAt, now)}</span>
              {mayServe && (
                <Button
                  look="quiet"
                  busy={busy}
                  disabled={!connected}
                  onClick={() => void save({ path: `/issues/${i.issueId}/close`, once: true })}
                >
                  Sorted
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* What Orders and QR ordering show for this table. Nothing when they are off. */}
      <DockSlot
        name="table.card"
        context={{
          tableId,
          sittingId: party.sittingId,
          sittingIds: sittingsOf(party).join(' '),
          ...(party.practice ? { practice: 'yes' } : {}),
        }}
      />

      {mayServe && (
        <>
          {/* Once the sum to pay is on the page, that says it. */}
          {refused !== undefined && party.owedPaise === null && (
            <p role="alert" className="text-error">
              {refused}
            </p>
          )}
          <div className="grid auto-cols-fr grid-flow-col gap-2">
            {party.bill === 'none' ? (
              <Button
                look="secondary"
                busy={busy}
                disabled={!connected}
                onClick={() => mark('due')}
              >
                Mark bill due
              </Button>
            ) : (
              <Button
                look="secondary"
                busy={busy}
                disabled={!connected}
                onClick={() => mark('none')}
              >
                Clear bill mark
              </Button>
            )}
            {/* With unpaid orders, they are what is marked, above. */}
            {party.bill !== 'paid' && party.owedPaise === null && (
              <Button
                look="secondary"
                busy={busy}
                disabled={!connected}
                onClick={() => mark('paid')}
              >
                Mark paid
              </Button>
            )}
          </div>
          {/* The next step once they have paid. Before that, the order is. */}
          <a
            href={`${href}/free`}
            className={cx(
              'flex min-h-touch items-center justify-center gap-2 rounded text-label-lg',
              party.bill === 'paid'
                ? 'bg-primary text-on-primary'
                : 'border border-outline bg-surface-bright',
            )}
          >
            <BrushCleaning aria-hidden className="size-5" />
            Free table
          </a>
          {extra.map((t) => (
            <Button
              key={t.tableId}
              look="quiet"
              busy={busy}
              onClick={() => {
                const to = refsOf(party).filter((x) => x.tableId !== t.tableId);
                void save(moveTo(party, to));
              }}
            >
              Give back {t.name}
            </Button>
          ))}
          {!connected && (
            <p className="text-caption text-on-surface-variant">
              {online
                ? 'Guests, bill marks and problems wait until this table is sent.'
                : 'Guests, bill marks and problems need the internet.'}
            </p>
          )}
        </>
      )}
      {(mayServe || (canChange && connected)) && (
        <details className="group">
          <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between px-1 text-label-lg [&::-webkit-details-marker]:hidden">
            More for this table
            <ChevronDown aria-hidden className="size-5 group-open:rotate-180" />
          </summary>
          <div className="grid grid-cols-2 gap-2">
            {mayServe && (
              <>
                <Action
                  href={`${href}/move`}
                  icon={<ArrowLeftRight aria-hidden className="size-5" />}
                >
                  Move
                </Action>
                <Action href={`${href}/join`} icon={<Merge aria-hidden className="size-5" />}>
                  Join tables
                </Action>
                <Button
                  look="secondary"
                  icon={<Users aria-hidden className="size-5" />}
                  disabled={!connected}
                  onClick={() => setCounting(true)}
                >
                  Guests
                </Button>
                {me.kind === 'staff' && (
                  <Button
                    look="secondary"
                    busy={busy}
                    disabled={!connected}
                    onClick={() => void save({ path: `${path}/handle` })}
                  >
                    I will look after it
                  </Button>
                )}
              </>
            )}
            {canChange && connected && (
              <Action
                href={`${href}/problem`}
                icon={<TriangleAlert aria-hidden className="size-5" />}
              >
                Report a problem
              </Action>
            )}
          </div>
        </details>
      )}
      {counting && (
        <Guests
          now={party.guests}
          busy={busy}
          seats={floor.tables.filter((t) => t.sittingId === party.sittingId)}
          onClose={() => setCounting(false)}
          onSave={async (guests) => {
            if (await save({ path: `${path}/guests`, method: 'PUT', body: { guests } })) {
              setCounting(false);
            }
          }}
        />
      )}
    </section>
  );
}

function Action({
  href,
  icon,
  children,
}: {
  href: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      className="flex min-h-touch items-center justify-center gap-2 rounded border border-outline bg-surface-bright px-3 text-label-lg"
    >
      {icon}
      {children}
    </a>
  );
}

function Guests({
  now,
  seats,
  busy,
  onSave,
  onClose,
}: {
  now: number | null;
  seats: { seats: number }[];
  busy: boolean;
  onSave: (guests: number | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(now === null ? '' : String(now));
  const guests = value === '' ? null : Number(value);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Guests"
      actions={
        <Button block busy={busy} disabled={guests === 0} onClick={() => onSave(guests)}>
          Save
        </Button>
      }
    >
      <Field
        label="How many"
        inputMode="numeric"
        hint={`${seats.reduce((n, t) => n + t.seats, 0)} seats here`}
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 3))}
      />
    </Sheet>
  );
}
