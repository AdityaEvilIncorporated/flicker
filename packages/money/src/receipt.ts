/** Printed bills and kitchen slips: layout, printer bytes and preview. Safe in the browser. */
export { COLS, encodeLines, toPrintable, type PrintLine } from './carried/escpos/encode.ts';
export { decodeEscpos, renderEscpos } from './carried/escpos/render.ts';
export {
  documentLines,
  encodeDocument,
  type BillDoc,
  type CancelDoc,
  type KotDoc,
  type PrintDoc,
  type TestDoc,
  type TicketLine,
} from './carried/escpos/documents.ts';
export { billToDoc, type BillLike } from './carried/shared/bill-doc.ts';
