import { isNoAnswer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Checkbox, Field, Select, useToast } from '@flicker/ui';
import { useState } from 'react';
import { BOARD, ConnectionNote, Header, Waiting } from './common';
import { STATIONS_PATH, useCanSave, useSave, useSettings } from './data';
import { KITCHEN_PATH, type Station, type Ticket } from './model';

interface Line {
  lineId: string;
  name: string;
  quantity: string;
  note: string;
  stationId: string;
  course: string;
  hold: boolean;
}

const emptyLine = (): Line => ({
  lineId: crypto.randomUUID(),
  name: '',
  quantity: '1',
  note: '',
  stationId: '',
  course: '',
  hold: false,
});

const COURSES = [
  { value: '', label: 'No course' },
  ...[1, 2, 3, 4].map((n) => ({ value: String(n), label: `Course ${n}` })),
];

/** For when the kitchen is used alone, or an order comes in some other way. */
export default function NewTicket({
  canChange,
  orderId,
  practice = false,
}: {
  canChange: boolean;
  orderId: string | undefined;
  /** To try everything out: marked as such, and never counted. */
  practice?: boolean;
}) {
  const stations = useSettings<{ stations: Station[] }>(STATIONS_PATH);
  const order = useServer<{ tickets: Ticket[] }>(
    orderId ? `${KITCHEN_PATH}/orders/${orderId}` : STATIONS_PATH,
  );
  const [ticketId, setTicketId] = useState(() => crypto.randomUUID());
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const toast = useToast();
  const { save, busy, canKeep } = useSave(() => undefined);
  const can = useCanSave(undefined);
  // This device never saw the stations: then everything goes to the main one.
  const none = canKeep && stations.error && isNoAnswer(stations.error) ? [] : undefined;
  const found = stations.data?.stations ?? none;
  const to = (orderId ? order.data?.tickets?.[0]?.label : label.trim()) ?? '';
  if (!found || (orderId && to === ''))
    return (
      <Waiting
        error={stations.error ?? order.error}
        reload={() => {
          stations.reload();
          order.reload();
        }}
      />
    );

  const change = (lineId: string, part: Partial<Line>) =>
    setLines(lines.map((l) => (l.lineId === lineId ? { ...l, ...part } : l)));

  async function send() {
    const content = {
      note: note.trim() || null,
      lines: lines.map((l) => ({
        lineId: l.lineId,
        name: l.name.trim(),
        amount: { unit: 'piece' as const, count: Number(l.quantity) },
        note: l.note.trim() || null,
        stationId: l.stationId || null,
        course: l.course ? Number(l.course) : null,
        hold: l.course !== '' && l.hold,
      })),
    };
    const about = orderId ? { orderId } : {};
    const sent = await save(
      '/tickets',
      {
        id: ticketId,
        to: orderId ? { orderId } : practice ? { practice: true } : { label: to },
        ...content,
      },
      // Practising needs the server.
      practice
        ? {}
        : {
            here: { kind: 'kitchen.ticket.add', body: { to: { ...about, label: to }, ...content } },
          },
    );
    if (!sent) return;
    toast(sent === 'here' ? 'Saved on this device, to be sent later' : 'Sent to the kitchen');
    setTicketId(crypto.randomUUID());
    window.location.hash = BOARD;
  }

  return (
    <form
      className="mx-auto flex w-full max-w-md flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Header
        back={practice ? '#/setup' : BOARD}
        title={orderId ? `Add to ${to}` : practice ? 'Practice ticket' : 'New ticket'}
      />
      {practice && (
        <p className="text-on-surface-variant">
          The kitchen sees it like a real one, marked as practice. It is never counted.
        </p>
      )}
      <ConnectionNote error={undefined} looking={practice} />
      {!orderId && !practice && (
        <Field
          label="Table or name"
          value={label}
          required
          maxLength={80}
          onChange={(e) => setLabel(e.target.value)}
        />
      )}
      {lines.map((line, i) => (
        <fieldset
          key={line.lineId}
          className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
        >
          <legend className="sr-only">Item {i + 1}</legend>
          <div className="flex gap-2">
            <div className="grow">
              <Field
                label="Item"
                value={line.name}
                required
                maxLength={80}
                onChange={(e) => change(line.lineId, { name: e.target.value })}
              />
            </div>
            <div className="w-24">
              <Field
                label="How many"
                type="number"
                inputMode="numeric"
                min={1}
                max={999}
                required
                value={line.quantity}
                onChange={(e) => change(line.lineId, { quantity: e.target.value })}
              />
            </div>
          </div>
          <Field
            label="Note"
            value={line.note}
            maxLength={300}
            onChange={(e) => change(line.lineId, { note: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-2">
            {found.length > 1 && (
              <Select
                label="Station"
                value={line.stationId}
                options={[
                  { value: '', label: 'Main' },
                  ...found.filter((s) => !s.main).map((s) => ({ value: s.id, label: s.name })),
                ]}
                onChange={(stationId) => change(line.lineId, { stationId })}
              />
            )}
            <Select
              label="Course"
              value={line.course}
              options={COURSES}
              onChange={(course) => change(line.lineId, { course })}
            />
          </div>
          {line.course !== '' && (
            <Checkbox
              label="Hold until asked"
              checked={line.hold}
              onChange={(hold) => change(line.lineId, { hold })}
            />
          )}
          {lines.length > 1 && (
            <Button
              look="quiet"
              onClick={() => setLines(lines.filter((l) => l.lineId !== line.lineId))}
            >
              Remove item
            </Button>
          )}
        </fieldset>
      ))}
      <Button look="secondary" onClick={() => setLines([...lines, emptyLine()])}>
        Add another item
      </Button>
      <Field
        label="Note for the whole ticket"
        value={note}
        maxLength={300}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button
        type="submit"
        busy={busy}
        disabled={!canChange || !(practice ? can.reaches : can.taps)}
      >
        Send to kitchen
      </Button>
    </form>
  );
}
