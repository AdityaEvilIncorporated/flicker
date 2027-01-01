import { rupees } from '@flicker/dock-sdk/counter';
import { useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Dialog, Empty, Field, PageHeader, TextArea, useToast } from '@flicker/ui';
import { useState } from 'react';
import {
  Hint,
  LIST,
  Line,
  NeedsInternet,
  NOTE,
  PAGE,
  Pick,
  post,
  Problem,
  useWork,
  Waiting,
} from './common';
import { PaymentSheet, UndoSheet } from './Money';
import {
  editHref,
  eventHref,
  monthHref,
  EVENTS,
  PATH,
  sheetHref,
  stateText,
  titleOf,
  undoText,
  wayText,
  type EventView,
  type PaymentView,
} from './model';
import { Pair, Quote } from './Quote';
import { SendSheet } from './SendSheet';
import { dayText, guestsText, minuteText, whenText } from './words';

type Version = EventView['versions'][number];
type Open = 'send' | 'payment' | 'refund' | 'notes' | 'cancel' | { readonly undo: PaymentView };

/** One event, from its first quote to the last payment. */
export function EventPage({
  id,
  canChange,
  canFinish,
  mayQuote,
}: {
  id: string;
  canChange: boolean;
  canFinish: boolean;
  mayQuote: boolean;
}) {
  const { data, error, reload } = useServer<{ event: EventView }>(`${PATH}/events/${id}`, {
    live: { recordIds: [id] },
  });
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Event" back={EVENTS} />
        {error?.status === 404 ? (
          <Empty title="This event is not here">Look for it in the calendar.</Empty>
        ) : (
          <Waiting error={error} reload={reload} />
        )}
      </div>
    );
  }
  return <Shown event={data.event} reload={reload} {...{ canChange, canFinish, mayQuote }} />;
}

function Shown({
  event,
  reload,
  canChange,
  canFinish,
  mayQuote,
}: {
  event: EventView;
  reload: () => void;
  canChange: boolean;
  canFinish: boolean;
  mayQuote: boolean;
}) {
  const { can } = useSignedIn();
  const online = useOnline();
  const { run, busy, problem } = useWork();
  const [open, setOpen] = useState<Open>();
  const newest = event.versions.at(-1);
  const [shownId, setShownId] = useState<string>();
  const agreed = event.versions.find((one) => one.id === event.agreedId);
  const sent = event.versions.find((one) => one.id === event.sentId);
  const current = agreed ?? sent ?? newest;
  const shown = event.versions.find((one) => one.id === shownId) ?? newest;
  if (current === undefined || newest === undefined || shown === undefined) return null;

  const isOver = event.state === 'cancelled' || event.customer.deleted;
  const isDraft = newest.sentAt === null;
  const isBooked = agreed !== undefined && event.cancelled === null;
  const close = () => setOpen(undefined);
  const done = () => {
    close();
    reload();
  };
  /** What was on the page is sent, and nothing else: the server compares. */
  const send = () =>
    run(async () => {
      if (isDraft) {
        const { id: versionId, number, revision } = newest;
        await post(`/events/${event.id}/send`, { versionId, seen: { number, revision } });
        reload();
      }
      setOpen('send');
    });
  const asked = sent?.answers.filter((one) => one.kind === 'change') ?? [];
  const mayPay = canFinish && isBooked && event.leftPaise > 0 && can('payments.record');
  return (
    <div className={PAGE}>
      <PageHeader title={titleOf(current)} back={monthHref(current.day.slice(0, 7))} />
      <NeedsInternet />
      <section aria-label="Event" className="panel p-4">
        <p className="figure text-headline">
          {stateText({ state: event.state, booked: isBooked })}
        </p>
        <p className="text-label-lg">
          {dayText(current.day)}, {minuteText(current.minute)}
        </p>
        <p>
          {guestsText(current.guests)}
          {current.place !== null && `, ${current.place}`}
        </p>
        <p className="text-on-surface-variant">
          {event.customer.deleted
            ? 'The customer was deleted'
            : `For ${event.customer.name ?? 'a customer without a name'}`}
        </p>
      </section>
      {event.cancelled !== null && (
        <p role="status" className={NOTE}>
          Cancelled on {whenText(event.cancelled.at)}
          {event.cancelled.reason === null ? '' : `: ${event.cancelled.reason}`}.{' '}
          {event.paidPaise > 0
            ? `${rupees(event.paidPaise)} that the customer paid is still with you.`
            : event.payments.length > 0
              ? 'None of the customer’s money is with you.'
              : 'Nothing was paid.'}
        </p>
      )}
      {event.cancelled === null && event.sameDay.length > 0 && (
        <section aria-label="Same day" className={NOTE}>
          <p>Also on this day:</p>
          <ul>
            {event.sameDay.map((one) => (
              <li key={one.id}>
                <a href={eventHref(one.id)} className="inline-flex min-h-6 items-center underline">
                  {titleOf(one)}
                </a>{' '}
                at {minuteText(one.minute)}, {guestsText(one.guests)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {event.state === 'asked' && (
        <section aria-labelledby="asked" className="flex flex-col gap-2">
          <h2 id="asked" className="text-title">
            The customer wants a change
          </h2>
          <ul className={LIST}>
            {asked.map((one) => (
              <li key={one.id} className="px-4 py-3">
                <p className="break-words whitespace-pre-line">{one.text}</p>
                <p className="text-caption text-on-surface-variant">
                  {one.name}, {whenText(one.at)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(isBooked || event.payments.length > 0) && (
        <Payments
          event={event}
          agreed={agreed}
          mayGiveBack={canFinish && online && can('payments.reverse')}
          onOpen={setOpen}
        />
      )}

      <section aria-labelledby="quote" className="flex flex-col gap-3">
        <h2 id="quote" className="text-title">
          Quote
        </h2>
        {event.versions.length > 1 && (
          <Pick
            label="Version"
            value={shown.id}
            options={[...event.versions]
              .reverse()
              .map((one) => ({ value: one.id, label: `Version ${one.number}` }))}
            onChange={setShownId}
          />
        )}
        <p>{fateOf(shown, newest)}</p>
        {shown.id !== current.id && <Differences from={current} to={shown} />}
        <Quote quote={shown} label={`Version ${shown.number}`} />
      </section>

      {!event.customer.deleted && (
        <section aria-labelledby="notes" className="flex flex-col gap-2">
          <h2 id="notes" className="text-title">
            Notes for the kitchen
          </h2>
          {event.notes !== null && (
            <p className="panel p-4 break-words whitespace-pre-line">{event.notes}</p>
          )}
          {event.notes === null && (
            <Hint>Only staff see them, so they can change without asking the customer.</Hint>
          )}
          {canFinish && mayQuote && !isOver && (
            <Button look="secondary" disabled={!online} onClick={() => setOpen('notes')}>
              {event.notes === null ? 'Add notes' : 'Change notes'}
            </Button>
          )}
        </section>
      )}
      {isBooked && (
        <ul className={LIST}>
          <Line href={sheetHref(event.id)} name="Event sheet" under="Without prices" />
        </ul>
      )}
      {canFinish && mayQuote && event.cancelled === null && (
        <Button look="quiet" disabled={!online} onClick={() => setOpen('cancel')}>
          Cancel this event
        </Button>
      )}
      <Problem text={problem} />
      {!isOver && (mayPay || mayQuote) && (canChange || canFinish) && (
        <div className="footbar">
          {canChange && (
            <Button
              // Whoever asked for a change waits for another quote, not for the same link.
              look={event.state === 'asked' && !isDraft ? 'primary' : 'secondary'}
              disabled={!online}
              onClick={() => (window.location.hash = editHref(event.id))}
            >
              Change quote
            </Button>
          )}
          {mayQuote && (isDraft ? canChange : canFinish) && (
            <Button
              look={isDraft || (!mayPay && event.state !== 'asked') ? 'primary' : 'secondary'}
              busy={busy}
              disabled={!online}
              onClick={() => void send()}
            >
              {isDraft ? `Send quote, ${rupees(newest.totalPaise)}` : 'Show the link'}
            </Button>
          )}
          {mayPay && !(isDraft && canChange) && (
            <Button disabled={!online} onClick={() => setOpen('payment')}>
              Note a payment
            </Button>
          )}
        </div>
      )}

      {open === 'send' && (
        <SendSheet eventId={event.id} name={event.customer.name} onClose={close} />
      )}
      {(open === 'payment' || open === 'refund') && (
        <PaymentSheet event={event} kind={open} onClose={close} onDone={done} />
      )}
      {typeof open === 'object' && (
        <UndoSheet eventId={event.id} payment={open.undo} onClose={close} onDone={done} />
      )}
      {open === 'notes' && <NotesDialog event={event} onClose={close} onDone={done} />}
      {open === 'cancel' && <CancelDialog event={event} onClose={close} onDone={done} />}
    </div>
  );
}

/** What became of one version. */
function fateOf(version: Version, newest: Version): string {
  const agreed = version.answers.find((one) => one.kind === 'agreed');
  if (agreed !== undefined) {
    return `${agreed.name ?? 'The customer'} agreed on ${whenText(agreed.at)}.`;
  }
  if (version.sentAt === null) return 'Not sent yet. The customer does not see it.';
  const sent = `Sent on ${whenText(version.sentAt)}`;
  return version.id === newest.id ? `${sent}. Not agreed yet.` : `${sent}. Never agreed.`;
}

/** What is different from the version that counts now, in one line each. */
function Differences({ from, to }: { from: Version; to: Version }) {
  const when = (one: Version) => `${dayText(one.day)}, ${minuteText(one.minute)}`;
  const rows = [
    ['Day', when(from), when(to)],
    ['Guests', String(from.guests), String(to.guests)],
    ['Place', from.place ?? '', to.place ?? ''],
    ['Total', rupees(from.totalPaise), rupees(to.totalPaise)],
  ].filter(([, before, after]) => before !== after);
  if (rows.length === 0) return null;
  return (
    <ul aria-label={`Compared with version ${from.number}`} className={LIST}>
      {rows.map(([name, before, after]) => (
        <li key={name} className="px-4 py-3">
          <span className="text-label-lg">{name}</span>: {after}, before {before}
        </li>
      ))}
    </ul>
  );
}

function Payments({
  event,
  agreed,
  mayGiveBack,
  onOpen,
}: {
  event: EventView;
  agreed: Version | undefined;
  mayGiveBack: boolean;
  onOpen: (open: Open) => void;
}) {
  const isBooked = agreed !== undefined && event.cancelled === null;
  return (
    <section aria-labelledby="payments" className="flex flex-col gap-2">
      <h2 id="payments" className="text-title">
        Payments
      </h2>
      <div className="panel flex flex-col gap-1 px-4 py-3">
        {isBooked && <Pair name="Agreed" value={rupees(agreed.totalPaise)} />}
        <Pair name="Paid" value={rupees(event.paidPaise)} />
        {isBooked &&
          (event.leftPaise < 0 ? (
            <Pair strong name="To give back" value={rupees(-event.leftPaise)} />
          ) : (
            <Pair strong name="Left to pay" value={rupees(event.leftPaise)} />
          ))}
      </div>
      {event.payments.length > 0 && (
        <ul aria-label="Payments" className={LIST}>
          {event.payments.map((one) => (
            <li key={one.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
              <span className="min-w-0 grow">
                <span className="block text-label-lg">
                  {one.kind === 'refund' ? 'Given back' : 'Paid'} {rupees(one.amountPaise)}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  {dayText(one.day)}, {wayText(one.way)}
                  {one.undone !== null && `. Does not count: ${undoText(one.undone).toLowerCase()}`}
                </span>
              </span>
              {mayGiveBack && one.undone === null && (
                <Button
                  look="quiet"
                  aria-label={`Wrong entry, ${rupees(one.amountPaise)}`}
                  onClick={() => onOpen({ undo: one })}
                >
                  Wrong
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayGiveBack && event.paidPaise > 0 && (
        <Button look="secondary" onClick={() => onOpen('refund')}>
          Give money back
        </Button>
      )}
    </section>
  );
}

interface DialogProps {
  readonly event: EventView;
  readonly onClose: () => void;
  readonly onDone: () => void;
}
function NotesDialog({ event, onClose, onDone }: DialogProps) {
  const [notes, setNotes] = useState(event.notes ?? '');
  const { run, busy, problem } = useWork();
  const save = () =>
    run(async () => {
      await post(`/events/${event.id}/notes`, { notes: notes.trim() || null });
      onDone();
    });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Notes for the kitchen"
      actions={
        <Button busy={busy} onClick={() => void save()}>
          Save notes
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <TextArea
          label="Notes"
          hint="Such as who to call there, and what to take along."
          rows={5}
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}

function CancelDialog({ event, onClose, onDone }: DialogProps) {
  const [reason, setReason] = useState('');
  const toast = useToast();
  const { run, busy, problem } = useWork();
  const cancel = () =>
    run(async () => {
      await post(`/events/${event.id}/cancel`, { reason: reason.trim() });
      toast('Event cancelled');
      onDone();
    });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Cancel this event?"
      actions={
        <Button
          look="danger"
          busy={busy}
          disabled={reason.trim() === ''}
          onClick={() => void cancel()}
        >
          Cancel event
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>
          This cannot be undone. The customer’s page will say that it is cancelled.{' '}
          {event.paidPaise > 0
            ? `They have paid ${rupees(event.paidPaise)}. Note here what you give back.`
            : 'They have paid nothing.'}
        </p>
        <Field
          label="Reason"
          hint="Only staff see it."
          maxLength={300}
          autoComplete="off"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}
