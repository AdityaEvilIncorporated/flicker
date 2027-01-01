import {
  byRate,
  addUp,
  isNothing,
  NONE,
  plus,
  rateOf,
  type Amounts,
  type Papers,
  type Rate,
} from './papers';

/**
 * The month's GSTR-1 as the JSON that the GST portal takes ("Prepare offline", "Upload"). Nobody
 * publishes its exact rules: this follows what the portal's own offline tool writes. Nothing is filed
 * here, and an accountant has to check it.
 *
 * A restaurant's service is taxed where it is served, so everything is inside the state: CGST and SGST.
 */

/** Rupees with two places, worked out without fractions of a paisa. */
const rupees = (paise: number) => Number((paise / 100).toFixed(2));
const day = (iso: string) => iso.split('-').reverse().join('-');
const taxes = (sum: Amounts) => ({
  ...{ txval: rupees(sum.taxablePaise), camt: rupees(sum.cgstPaise) },
  ...{ samt: rupees(sum.sgstPaise), csamt: 0 },
});
type WithRate = Rate & { readonly sum: Amounts };
const inGst = (all: readonly WithRate[]) =>
  all.filter((r) => r.kind === 'gst' && !isNothing(r.sum));

/** What is taxed on one bill or note, a line for each rate. */
const items = (rates: readonly WithRate[]) =>
  inGst(rates).map(({ percent, sum }) => ({
    num: percent * 100 + 1,
    itm_det: { rt: percent, ...taxes(sum) },
  }));

/**
 * Only what was sold under the regular scheme. Under the composition scheme a restaurant files another
 * return, also for a bill with the GSTIN of its buyer.
 */
const regular = <T extends { readonly regime: string }>(all: readonly T[]) =>
  all.filter((one) => one.regime === 'regular');
const others = (papers: Papers) => regular(papers.rows);

export const isRegular = (papers: Papers): boolean =>
  [papers.bills, papers.notes, papers.rows].some(
    (all) => regular<{ regime: string }>(all).length > 0,
  );

export function makeGstr1(papers: Papers, gstin: string, month: string) {
  const pos = gstin.slice(0, 2);
  const byBuyer = <T extends { readonly gstin: string }, V>(all: readonly T[], of: (one: T) => V) =>
    [...Map.groupBy(all, (one) => one.gstin)].map(([ctin, mine]) => ({ ctin, list: mine.map(of) }));

  const taxed = regular(papers.bills).filter((b) => items(byRate(b.rows)).length > 0);
  const b2b = byBuyer(taxed, (b) => ({
    ...{
      inum: b.number,
      idt: day(b.day),
      val: rupees(b.totalPaise),
      pos,
      rchrg: 'N',
      inv_typ: 'R',
    },
    itms: items(byRate(b.rows)),
  })).map(({ ctin, list }) => ({ ctin, inv: list }));
  const lowered = regular(papers.notes).filter((n) => items(byRate(n.rows)).length > 0);
  const cdnr = byBuyer(lowered, (n) => ({
    ...{ ntty: 'C', nt_num: n.number, nt_dt: day(n.day), val: rupees(n.totalPaise), pos },
    ...{ rchrg: 'N', inv_typ: 'R', itms: items(byRate(n.rows)) },
  })).map(({ ctin, list }) => ({ ctin, nt: list }));

  // Credit notes for everybody else are not listed: they make these sums smaller.
  const net = (row: Papers['rows'][number]) => plus(row.billed, row.credited, -1);
  const b2c = addUp(others(papers), (row) => rateOf(row.taxClass), net);
  const b2cs = inGst(b2c).map(({ percent, sum }) => ({
    ...{ sply_ty: 'INTRA', typ: 'OE', pos, rt: percent, ...taxes(sum) },
  }));

  const ofBusiness = [
    ...regular(papers.bills).flatMap((b) =>
      b.rows.map((row) => ({ ...b, row, sum: plus(NONE, row) })),
    ),
    ...regular(papers.notes).flatMap((n) =>
      n.rows.map((row) => ({ ...n, row, sum: plus(NONE, row, -1) })),
    ),
  ].map(({ serviceCode, row, sum }) => ({ serviceCode, taxClass: row.taxClass, sum }));
  const ofOthers = others(papers).map((row) => ({
    ...{ serviceCode: row.serviceCode, taxClass: row.taxClass, sum: net(row) },
  }));
  const summary = (rows: typeof ofOthers) =>
    addUp(
      rows.filter((row) => rateOf(row.taxClass).kind !== 'outside'),
      (row) => ({ code: row.serviceCode, percent: rateOf(row.taxClass).percent }),
      (row) => row.sum,
    )
      .filter((row) => !isNothing(row.sum))
      .map(({ code, percent, sum }, index) => ({
        ...{ num: index + 1, hsn_sc: code, desc: 'Restaurant service', uqc: 'NA', qty: 0 },
        ...{ rt: percent, ...taxes(sum) },
      }));

  const untaxed = (sply_ty: string, rows: typeof ofOthers) => {
    const of = (kind: Rate['kind']) =>
      rows.reduce(
        (all, row) => (rateOf(row.taxClass).kind === kind ? all + row.sum.taxablePaise : all),
        0,
      );
    const sums = [of('exempt'), of('nil'), of('outside')] as const;
    if (sums.every((paise) => paise === 0)) return [];
    const [expt_amt, nil_amt, ngsup_amt] = sums.map(rupees);
    return [{ sply_ty, expt_amt, nil_amt, ngsup_amt }];
  };
  const nil = [...untaxed('INTRAB2B', ofBusiness), ...untaxed('INTRAB2C', ofOthers)];

  const issued = (doc_num: number, kind: 'bill' | 'credit_note') => {
    const mine = papers.numbers.filter((one) => one.kind === kind);
    if (mine.length === 0) return [];
    const docs = mine.map((one, index) => ({
      ...{ num: index + 1, from: one.first, to: one.last, totnum: one.issued + one.missing },
      // A number that was never used counts as cancelled, or the sums would not fit.
      ...{ cancel: one.voided + one.missing, net_issue: one.issued - one.voided },
    }));
    return [{ doc_num, docs }];
  };
  const [year, number] = month.split('-');
  return {
    ...{ gstin, fp: `${number}${year}` },
    ...(b2b.length > 0 ? { b2b } : {}),
    ...(b2cs.length > 0 ? { b2cs } : {}),
    ...(cdnr.length > 0 ? { cdnr } : {}),
    ...(nil.length > 0 ? { nil: { inv: nil } } : {}),
    hsn: { hsn_b2b: summary(ofBusiness), hsn_b2c: summary(ofOthers) },
    doc_issue: { doc_det: [...issued(1, 'bill'), ...issued(5, 'credit_note')] },
  };
}

/** What the page shows of the file, so that it can be compared with the bills. */
export function sumGst(papers: Papers) {
  const rows = [
    ...regular(papers.bills).flatMap((b) =>
      b.rows.map((r) => ({ c: r.taxClass, sum: plus(NONE, r) })),
    ),
    ...regular(papers.notes).flatMap((n) =>
      n.rows.map((r) => ({ c: r.taxClass, sum: plus(NONE, r, -1) })),
    ),
    ...others(papers).map((r) => ({ c: r.taxClass, sum: plus(r.billed, r.credited, -1) })),
  ];
  const sumOf = (isOutside: boolean) =>
    rows
      .filter((r) => (rateOf(r.c).kind === 'outside') === isOutside)
      .reduce((all, r) => plus(all, r.sum), NONE);
  const { taxablePaise, cgstPaise, sgstPaise } = sumOf(false);
  return {
    businessBills: regular(papers.bills).length,
    otherBills: papers.days.reduce((all, d) => all + d.regularBills, 0),
    creditNotes:
      regular(papers.notes).length + papers.days.reduce((all, d) => all + d.regularNotes, 0),
    /** Bills and credit notes under another scheme. */
    leftOut:
      [...papers.bills, ...papers.notes].filter((one) => one.regime !== 'regular').length +
      papers.days.reduce((all, d) => all + d.bills + d.notes - d.regularBills - d.regularNotes, 0),
    ...{ taxablePaise, cgstPaise, sgstPaise, outsidePaise: sumOf(true).taxablePaise },
  };
}
