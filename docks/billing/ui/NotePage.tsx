import { Printer } from 'lucide-react';
import { Button, Empty } from '@flicker/ui';
import { CARD, Header, OfflineNote, Pair, Waiting } from './common';
import { useBill } from './data';
import { billHref, clockText, dayText, exact, lineText, rupees, type Bill } from './model';
import { BilledTo, Seller } from './Paper';

const BLOCK = 'flex flex-col gap-1 p-3';

/** One credit note, with all that GST wants on it (rule 53). */
export function NotePage({ billId, noteId }: { billId: string; noteId: string }) {
  const { bill, error, reload } = useBill(billId);
  if (!bill) return <Waiting error={error} reload={reload} what="the credit note" />;
  const note = bill.creditNotes?.find((n) => n.id === noteId);
  if (!note) return <Empty title="This credit note is not here" />;
  return (
    <>
      <div className="print:hidden">
        <Header back={billHref(billId)} title="Credit note" />
      </div>
      <OfflineNote>No internet. You can still open and print it.</OfflineNote>
      <NotePaper bill={bill} note={note} />
      <PrintButton />
    </>
  );
}

/** The browser's own print window, which also makes a PDF to send. */
export const PrintButton = () => (
  <Button
    look="secondary"
    className="print:hidden"
    icon={<Printer aria-hidden className="size-5" />}
    onClick={() => window.print()}
  >
    Print or save as PDF
  </Button>
);

function NotePaper({ bill, note }: { bill: Bill; note: NonNullable<Bill['creditNotes']>[number] }) {
  const nameOf = (position: number) => {
    const line = bill.lines.find((l) => l.position === position);
    return line ? lineText(line) : 'Service charge';
  };
  return (
    <section aria-label={`Credit note ${note.number}`} className={CARD}>
      <Seller business={bill.business} />
      <div className={BLOCK}>
        <Pair
          name={<span className="text-label-lg">Credit note</span>}
          value={`${dayText(note.issuedAt)}, ${clockText(note.issuedAt)}`}
        />
        <p>{note.number}</p>
        <p className="text-caption text-on-surface-variant">
          For bill {bill.number} of {dayText(bill.issuedAt)}
        </p>
        <p className="text-caption break-words text-on-surface-variant">{note.reason}</p>
      </div>
      <BilledTo buyer={bill.buyer} />
      <ul aria-label="Given back, before tax" className={BLOCK}>
        <li className="text-caption text-on-surface-variant">Given back, before tax</li>
        {note.lines.map((l) => (
          <li key={l.position}>
            <Pair name={`From ${nameOf(l.position)}`} value={exact(l.taxablePaise)} />
          </li>
        ))}
      </ul>
      <div className={BLOCK}>
        {note.taxes.map((t) => (
          <div key={t.rate} className="flex flex-col gap-1">
            <Pair soft name={`CGST ${t.rate / 2}% on ${exact(t.taxable)}`} value={exact(t.cgst)} />
            <Pair soft name={`SGST ${t.rate / 2}% on ${exact(t.taxable)}`} value={exact(t.sgst)} />
          </div>
        ))}
        {note.vatTotals.map((t) => (
          <Pair soft key={t.rate} name={`VAT ${t.rate}%`} value={exact(t.vat)} />
        ))}
        {note.roundOffPaise !== 0 && (
          <Pair soft name="Round off" value={exact(note.roundOffPaise)} />
        )}
      </div>
      <div className={BLOCK}>
        <Pair strong name="Total given back" value={rupees(note.totalPaise)} />
      </div>
    </section>
  );
}
