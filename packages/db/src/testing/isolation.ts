import pg from 'pg';

type Row = Record<string, unknown>;

export interface IsolationCase {
  /** Address of the role the API uses. */
  url: string;
  table: string;
  /** Two restaurants. Rows that `row` points to must already exist for both. */
  tenants: [string, string];
  /** Optional rows inserted inside the rolled-back transaction so foreign keys succeed. */
  parents?: (tenantId: string) => readonly { readonly table: string; readonly row: Row }[];
  /** A complete, valid new row for this restaurant, with a new id each time. */
  row: (tenantId: string) => Row & { id: string };
  /** A valid change to one column. */
  change: Row;
}

/** A dock's cases by table name, exported from its `tests/isolation.ts`. */
export type IsolationCases = Record<string, Pick<IsolationCase, 'row' | 'change' | 'parents'>>;

/**
 * Tries to read, add, change, move and delete across two restaurants, in a transaction that is
 * undone. Every refusal is paired with the same step succeeding for the right restaurant, so a
 * refusal for some other reason does not count (L-024). Returns what went wrong; empty is a pass.
 */
export async function isolationProblems(test: IsolationCase): Promise<string[]> {
  const { table, tenants, parents, row, change } = test;
  const [a, b] = tenants;
  const problems: string[] = [];
  const name = pg.escapeIdentifier(table);
  const client = new pg.Client({ connectionString: test.url });
  await client.connect();

  const enter = (tenant: string) =>
    client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
  /** Runs one statement that may fail: the number of rows, or the error code. */
  const attempt = async (text: string, values: unknown[] = []): Promise<number | string> => {
    await client.query('SAVEPOINT attempt');
    try {
      return (await client.query(text, values)).rowCount ?? 0;
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT attempt');
      return e instanceof pg.DatabaseError ? (e.code ?? 'unknown') : 'unknown';
    }
  };
  const expect = async (what: string, wanted: number | string, got: Promise<number | string>) => {
    const result = await got;
    if (result !== wanted) problems.push(`${table}: ${what}: expected ${wanted}, got ${result}`);
  };
  const insertInto = (target: string, r: Row) => {
    const columns = Object.keys(r).map((c) => pg.escapeIdentifier(c));
    const marks = columns.map((_, i) => `$${i + 1}`);
    return attempt(
      `INSERT INTO ${pg.escapeIdentifier(target)} (${columns}) VALUES (${marks})`,
      Object.values(r),
    );
  };
  const insert = (r: Row) => insertInto(table, r);
  const read = (id: string) => attempt(`SELECT 1 FROM ${name} WHERE id = $1`, [id]);
  const update = (id: string, set: Row) => {
    const columns = Object.keys(set).map((c, i) => `${pg.escapeIdentifier(c)} = $${i + 2}`);
    return attempt(`UPDATE ${name} SET ${columns} WHERE id = $1`, [id, ...Object.values(set)]);
  };
  const remove = (id: string) => attempt(`DELETE FROM ${name} WHERE id = $1`, [id]);
  /** Records such as bills give no right to change or delete, so there is nothing to try. */
  const may = async (check: string) =>
    (await client.query<{ ok: boolean }>(`SELECT ${check} AS ok`, [name])).rows[0]?.ok;

  try {
    await client.query('BEGIN');
    if (parents !== undefined) {
      await enter(a);
      for (const p of parents(a))
        await expect(`seed parent ${p.table}`, 1, insertInto(p.table, p.row));
      await enter(b);
      for (const p of parents(b))
        await expect(`seed parent ${p.table}`, 1, insertInto(p.table, p.row));
    }
    const mine = row(a);
    const theirs = row(b);

    await enter(b);
    await expect('add own row', 1, insert(theirs));
    await enter(a);
    await expect('add own row', 1, insert(mine));
    await expect('read own row', 1, read(mine.id));
    await expect('read their row', 0, read(theirs.id));

    const valid = row(b);
    await expect('add a row for them', '42501', insert(valid));
    await enter(b);
    await expect('the same row, added by them', 1, insert(valid));
    await enter(a);

    if (await may(`has_any_column_privilege($1, 'UPDATE')`)) {
      await expect('change own row', 1, update(mine.id, change));
      await expect('change their row', 0, update(theirs.id, change));
      await expect('move own row to them', '42501', update(mine.id, { tenant_id: b }));
    }
    if (await may(`has_table_privilege($1, 'DELETE')`)) {
      await expect('delete their row', 0, remove(theirs.id));
      await expect('delete own row', 1, remove(mine.id));
    }

    await enter('');
    await expect('read with no restaurant', 0, attempt(`SELECT 1 FROM ${name}`));
    await expect('add with no restaurant', '42501', insert(row(a)));
    await enter(b);
    await expect('their row is still there', 1, read(theirs.id));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
  return problems;
}
