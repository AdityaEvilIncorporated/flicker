import { randomUUID } from 'node:crypto';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database, TenantSession, Tx } from '@flicker/db';
import { sql } from 'drizzle-orm';
import { strToU8, Zip, ZipDeflate } from 'fflate';
import { CSV_START, csvCell, csvLine } from './csv';

const ROWS_AT_A_TIME = 500;

/**
 * Tables the download leaves out, each with the reason. Every other table with restaurant data is
 * found in the database and included, so a new kind of record joins by itself (L-144).
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  event_deliveries: 'Which feature has read which internal message. It holds ids only.',
  events: 'Internal messages between features. They hold ids only.',
  pin_attempts: 'Counts wrong PINs for the lockout. It is not a business record.',
};

/** Keys and codes are never written to a file, the owner's included. */
const SECRET_COLUMN_RE = /(^|_)(hash|secret|token|password|cipher|ciphertext|encrypted)($|_)/;
export const isSecretColumn = (name: string): boolean => SECRET_COLUMN_RE.test(name);

const GUIDE = `Your data

Each .csv file holds one kind of record. Open them in Excel, Google Sheets or any similar program.

- Columns ending in _paise are amounts in paise. Divide by 100 for rupees.
- Times are India time.
- Records point to each other by id. For example, outlet_id in devices.csv is the id in outlets.csv.
- PINs and sign-in keys are never included.
- A ' in front of a text stops your spreadsheet program from running it as a formula.
`;

interface Column {
  readonly name: string;
  readonly isText: boolean;
}

/** This restaurant's tables and their columns, as they are in the database now. */
async function listTables(tx: Tx): Promise<Map<string, Column[]>> {
  const { rows } = await tx.execute<{ table: string; column: string; text: boolean }>(sql`
    SELECT c.relname AS "table", a.attname AS "column",
           t.typcategory NOT IN ('N', 'D', 'B') AND t.typname <> 'uuid' AS text
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_type t ON t.oid = a.atttypid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
       AND NOT c.relispartition
       AND EXISTS (SELECT 1 FROM pg_attribute k
                    WHERE k.attrelid = c.oid AND k.attname = 'tenant_id' AND NOT k.attisdropped)
     ORDER BY c.relname, a.attnum`);
  const tables = new Map<string, Column[]>();
  for (const row of rows) {
    if (Object.hasOwn(LEFT_OUT, row.table)) continue;
    const columns = tables.get(row.table) ?? [];
    tables.set(row.table, columns);
    if (row.column !== 'tenant_id' && !isSecretColumn(row.column)) {
      columns.push({ name: row.column, isText: row.text });
    }
  }
  return tables;
}

/** Writes a zip piece by piece, so that a big restaurant does not fill the server's memory. */
function zipInto(file: FileHandle) {
  let ready: Uint8Array[] = [];
  let failed: Error | undefined;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else ready.push(chunk);
  });
  return {
    zip,
    async save(): Promise<void> {
      if (failed !== undefined) throw failed;
      const chunks = ready;
      ready = [];
      for (const chunk of chunks) await file.writeFile(chunk);
    },
  };
}

export interface BuiltExport {
  readonly size: number;
  /** Its name is already gone from the disk, so closing it is all the cleaning up there is. */
  readonly file: FileHandle;
}

/**
 * Writes everything one restaurant has recorded into a zip of CSV files. It goes to a file first:
 * a slow download must not keep a database connection waiting.
 */
export async function buildExport(dataDb: Database, session: TenantSession): Promise<BuiltExport> {
  const path = join(tmpdir(), `export-${randomUUID()}`);
  const file = await open(path, 'wx+', 0o600);
  try {
    await rm(path);
    const { zip, save } = zipInto(file);
    const add = (name: string) => {
      const entry = new ZipDeflate(name, { level: 6 });
      zip.add(entry);
      return entry;
    };
    add('READ ME.txt').push(strToU8(GUIDE), true);

    await dataDb.withTenant(
      session,
      async (tx) => {
        await tx.execute(sql`SET LOCAL timezone = 'Asia/Kolkata'`);
        for (const [table, columns] of await listTables(tx)) {
          const entry = add(`${table}.csv`);
          entry.push(strToU8(CSV_START + csvLine(columns.map((c) => c.name))));
          // As text, so that amounts and times are written exactly as the database holds them.
          const list = sql.join(
            columns.map((c) => sql`${sql.identifier(c.name)}::text AS ${sql.identifier(c.name)}`),
            sql`, `,
          );
          await tx.execute(
            sql`DECLARE export_rows NO SCROLL CURSOR FOR
                SELECT ${list} FROM ${sql.identifier(table)} ORDER BY tenant_id, id`,
          );
          for (;;) {
            const { rows } = await tx.execute<Record<string, string | null>>(
              sql`FETCH ${sql.raw(String(ROWS_AT_A_TIME))} FROM export_rows`,
            );
            const lines = rows.map((row) =>
              csvLine(columns.map((c) => csvCell(row[c.name] ?? null, c.isText))),
            );
            const last = rows.length < ROWS_AT_A_TIME;
            entry.push(strToU8(lines.join('')), last);
            await save();
            if (last) break;
          }
          await tx.execute(sql`CLOSE export_rows`);
        }
      },
      { snapshot: true },
    );
    zip.end();
    await save();
    return { file, size: (await file.stat()).size };
  } catch (err) {
    await file.close();
    throw err;
  }
}
