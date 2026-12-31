import { tablesCalls, type Sitting, type TableView } from '../tables';
import { makeFake, no, yes } from './fake';

export const sampleTables = {
  t1: 'b1000000-0000-4000-8000-000000000001',
  t2: 'b1000000-0000-4000-8000-000000000002',
  /** Only there once somebody opened the practice tables. */
  p1: 'b1000000-0000-4000-8000-000000000011',
  p2: 'b1000000-0000-4000-8000-000000000012',
} as const;

/** A pretend Tables with two free tables, T1 and T2. */
export function fakeTables() {
  const tables: TableView[] = [
    { tableId: sampleTables.t1, name: 'T1', section: 'Hall', seats: 4, sittingId: null },
    { tableId: sampleTables.t2, name: 'T2', section: 'Hall', seats: 2, sittingId: null },
  ];
  const sittings = new Map<string, Sitting>();
  const mergedInto = new Map<string, string>();
  const issues = new Set<string>();
  /** Whose phone it is, for one that scanned a table its party has left. */
  const movedVisits = new Map<string, string>();

  const tableOf = (tableId: string) => tables.find((t) => t.tableId === tableId);
  const current = (sittingId: string): Sitting | undefined => {
    const next = mergedInto.get(sittingId);
    return next === undefined ? sittings.get(sittingId) : current(next);
  };
  const open = (sittingId: string): Sitting => {
    const found = current(sittingId);
    if (!found || found.endedAt !== null) throw new Error('No such open sitting');
    return found;
  };
  const leaveTables = (sitting: Sitting) => {
    for (const t of tables) if (t.sittingId === sitting.sittingId) t.sittingId = null;
  };

  const fake = makeFake(tablesCalls, {
    listTables: () => yes({ tables: structuredClone(tables) }),

    readSitting: ({ by }) => {
      if (by.kind === 'sitting') {
        const found = current(by.sittingId);
        return found ? yes({ sitting: structuredClone(found) }) : no('not_found');
      }
      const table = tableOf(by.tableId);
      if (!table) return no('not_found');
      const own = by.visitId === undefined ? undefined : movedVisits.get(by.visitId);
      const there = own ?? table.sittingId;
      const found = there === null ? undefined : current(there);
      if (found) return yes({ sitting: structuredClone(found) });
      return yes({ sitting: null, ...(table.practice ? { practice: true } : {}) });
    },

    openPractice: () => {
      if (!tables.some((t) => t.practice)) {
        tables.push(
          ...[sampleTables.p1, sampleTables.p2].map((tableId, i) => ({
            tableId,
            name: `Practice ${i + 1}`,
            section: null,
            seats: 4,
            sittingId: null,
            practice: true,
          })),
        );
      }
      return yes({
        tables: tables.filter((t) => t.practice).map(({ tableId, name }) => ({ tableId, name })),
      });
    },

    openSitting: ({ sittingId, tableId }) => {
      const table = tableOf(tableId);
      if (!table) return no('not_found');
      const there = table.sittingId === null ? undefined : current(table.sittingId);
      if (there) return yes({ sitting: structuredClone(there) });
      if (sittings.has(sittingId)) return no('id_used');
      const started: Sitting = {
        sittingId,
        tables: [{ tableId, name: table.name }],
        mergedSittingIds: [],
        startedAt: new Date().toISOString(),
        endedAt: null,
        handlerStaffId: null,
        ...(table.practice ? { practice: true } : {}),
      };
      sittings.set(sittingId, started);
      table.sittingId = sittingId;
      return yes({ sitting: structuredClone(started) });
    },

    reportIssue: ({ issueId, sittingId }) => {
      const found = current(sittingId);
      if (!found) return no('not_found');
      if (found.endedAt !== null) return no('table_closed');
      if (issues.has(issueId)) return no('id_used');
      issues.add(issueId);
      return yes({ issueId });
    },
  });

  return {
    ...fake,
    /** The practice tables are gone. Nobody sits there. */
    putAwayPractice() {
      if (tables.some((t) => t.practice && t.sittingId !== null)) throw new Error('Not free');
      tables.splice(0, tables.length, ...tables.filter((t) => !t.practice));
    },
    /** `at`: when it was really freed, for a device that says so late. */
    free(sittingId: string, at = new Date()) {
      const sitting = open(sittingId);
      sitting.endedAt = at.toISOString();
      leaveTables(sitting);
    },
    /** `visitIds` are the phones that scanned the table they leave. */
    move(sittingId: string, tableId: string, visitIds: readonly string[] = []) {
      const sitting = open(sittingId);
      const table = tableOf(tableId);
      if (!table || table.sittingId !== null) throw new Error('That table is not free');
      for (const id of visitIds) if (!movedVisits.has(id)) movedVisits.set(id, sittingId);
      leaveTables(sitting);
      table.sittingId = sitting.sittingId;
      sitting.tables = [{ tableId, name: table.name }];
    },
    /** The first party joins the second, and both tables now belong to the second. */
    merge(fromSittingId: string, intoSittingId: string) {
      const from = open(fromSittingId);
      const into = open(intoSittingId);
      if (from === into) throw new Error('They are already one party');
      for (const t of tables) if (t.sittingId === from.sittingId) t.sittingId = into.sittingId;
      into.tables.push(...from.tables);
      into.mergedSittingIds.push(from.sittingId, ...from.mergedSittingIds);
      mergedInto.set(from.sittingId, into.sittingId);
    },
  };
}
