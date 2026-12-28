/**
 * Compares the tables that exist with what the docks declare, so that a new table cannot be
 * forgotten (L-032). `actual` and `base` hold "schema.table" names. Returns the problems found.
 */
export function dockTableProblems({ actual, base, docks }) {
  const problems = [];
  const known = new Set(base);
  for (const { id, tables, cases } of docks) {
    for (const table of tables) {
      known.add(`public.${table}`);
      if (!actual.includes(`public.${table}`)) {
        problems.push(`${table}: in the manifest of "${id}" but no migration creates it`);
      }
      if (!Object.hasOwn(cases, table)) {
        problems.push(`${table}: has no isolation case in docks/${id}/tests/isolation.ts`);
      }
    }
    for (const table of Object.keys(cases)) {
      if (!tables.includes(table)) {
        problems.push(`${table}: has an isolation case but is not in the manifest of "${id}"`);
      }
    }
  }
  for (const table of actual) {
    if (!known.has(table)) problems.push(`${table}: not in any dock's manifest`);
  }
  return problems;
}
