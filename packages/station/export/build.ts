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
 * Tables the download leaves out, each with the reason. Every other table in the restaurant
 * database is found there and included, so a new kind of record joins by itself (L-144).
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  customer_repeats: 'Requests to add a customer who was already there. It holds ids only.',
  device_codes: 'Codes that added a device. The device itself is included.',
  dock_changes: 'Which changes one feature asked another to make. The change itself is included.',
  event_deliveries: 'Which feature has read which internal message. It holds ids only.',
  events: 'Internal messages between features. They hold ids only.',
  pin_attempts: 'Counts wrong PINs for the lockout. It is not a business record.',
};

interface Source {
  /** The column that says whose row it is. */
  readonly owner: string;
  readonly orderBy: readonly string[];
}

/** From the control database, which is mostly about sign-in, only these are the restaurant's. */
export const CONTROL_TABLES: Readonly<Record<string, Source>> = {
  tenants: { owner: 'id', orderBy: ['id'] },
  tenant_docks: { owner: 'tenant_id', orderBy: ['dock_id'] },
  tenant_legal: { owner: 'tenant_id', orderBy: ['created_at', 'id'] },
  tenant_agreements: { owner: 'tenant_id', orderBy: ['created_at', 'id'] },
};
export const CONTROL_LEFT_OUT: Readonly<Record<string, string>> = {
  admin_assignments: 'Who in our own team looks after which restaurant.',
  admin_log: "Our own team's work. What touches a restaurant is also in its activity log.",
  admin_members: 'Our own team.',
  auth_accounts: 'Sign-in belongs to a person, who may have more than one restaurant.',
  auth_sessions: 'The same.',
  auth_two_factors: 'The same, and it holds keys.',
  auth_users: 'The same. The app has no right to read it.',
  auth_verifications: 'Sign-in codes.',
  dock_controls: 'Emergency switches for all of Flicker. They say nothing about a restaurant.',
  ordering_control: 'One switch for all of Flicker. It says nothing about a restaurant.',
  price_list: 'Our prices for new restaurants.',
  site_versions: 'The words of our own public site. They say nothing about a restaurant.',
  enquiries: 'What visitors of our own public site wrote to us. They belong to no restaurant.',
  setup_list: 'Our setup cost for new restaurants.',
  signup_requests:
    'Asked and answered before the restaurant opened. The app has no right to read it.',
  tenant_dues: 'Whether a payment to us is due. The plan page shows it.',
  tenant_planned_removals: 'Which feature ends on which day. The plan page shows it.',
  tenant_members: 'Which people may sign in by email. The app has no right to read it.',
  tenant_payments: 'Our own record of the payments we received.',
  tenant_text_notices: 'Which emails about new terms were sent.',
  tenant_trial_notices: 'Which emails about the end of a trial were sent.',
  tenant_setup_prices: 'Who set it. The setup cost itself is in the agreement.',
  tenant_deals:
    'What our team wrote into the agreement. It is in the copy under Settings, Your agreement.',
  tenant_setup_starts: 'When we began your setup. You had an email that day.',
  pay_approvals:
    'Which card may be charged. The plan page shows it, and your bank has the approval.',
  pay_customers: 'Your number at the payment service.',
  pay_heard: 'When the payment service last wrote to us.',
  pay_orders: 'Requests for payment. Each one that was paid had a receipt by email.',
  pay_refunds: 'Money we sent back. The payment service told your bank.',
  pay_settings: 'Which ways to pay we offer.',
  whatsapp_chats:
    'Codes that tell which guest wrote to you on WhatsApp. Their answers are in the file.',
  whatsapp_counts: 'How many messages went out by themselves each month. Each one is in the file.',
  whatsapp_number: 'How our own WhatsApp number is. It says nothing about a restaurant.',
  tenant_prices: 'Owners are told the total and never the price of one feature.',
};

/** Keys and codes are never written to a file, the owner's included. */
const SECRET_COLUMN_RE = /(^|_)(hash|secret|token|password|cipher|ciphertext|encrypted)($|_)/;
export const isSecretColumn = (name: string): boolean => SECRET_COLUMN_RE.test(name);

const GUIDE = `Your data

Each .csv file holds one kind of record. Open them in Excel, Google Sheets or any similar program.

- Columns ending in _paise are amounts in paise. Divide by 100 for rupees.
- Times are India time.
- Records point to each other by id. For example, outlet_id in devices.csv is the id in outlets.csv.
- tenants.csv holds your restaurant's name, and tenant_docks.csv which features are switched on.
- tenant_legal.csv holds your legal details, one line for each change. The last line counts.
- tenant_agreements.csv holds what you agreed to: features, price and versions of the texts.
- Photos are in the photos folder. A photo's file name is its id.
- PINs and sign-in keys are never included.
- A ' in front of a text stops your spreadsheet program from running it as a formula.
`;

interface Column {
  /** Bytes, such as a photo. They go into files of their own. */
  readonly isFile: boolean;
  readonly name: string;
  readonly isText: boolean;
}

/** The tables in this database and their columns, as they are now. */
async function listTables(tx: Tx): Promise<Map<string, Column[]>> {
  const { rows } = await tx.execute<{
    table: string;
    column: string;
    text: boolean;
    file: boolean;
  }>(sql`
    SELECT c.relname AS "table", a.attname AS "column",
           t.typcategory NOT IN ('N', 'D', 'B') AND t.typname <> 'uuid' AS text,
           t.typname = 'bytea' AS file
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_type t ON t.oid = a.atttypid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
       AND NOT c.relispartition
     ORDER BY c.relname, a.attnum`);
  const tables = new Map<string, Column[]>();
  for (const row of rows) {
    const columns = tables.get(row.table) ?? [];
    tables.set(row.table, columns);
    if (row.column !== 'tenant_id' && !isSecretColumn(row.column)) {
      columns.push({ name: row.column, isText: row.text, isFile: row.file });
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
export async function buildExport(
  databases: { readonly control: Database; readonly data: Database },
  session: TenantSession,
): Promise<BuiltExport> {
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

    const writeTable = async (tx: Tx, table: string, all: Column[], source: Source) => {
      const columns = all.filter((c) => !c.isFile);
      const entry = add(`${table}.csv`);
      entry.push(strToU8(CSV_START + csvLine(columns.map((c) => c.name))));
      // As text, so that amounts and times are written exactly as the database holds them.
      const list = columns.map(
        (c) => sql`${sql.identifier(c.name)}::text AS ${sql.identifier(c.name)}`,
      );
      const order = source.orderBy.map((c) => sql.identifier(c));
      // The row rules already pick this restaurant's rows. This is the second lock.
      await tx.execute(
        sql`DECLARE export_rows NO SCROLL CURSOR FOR
            SELECT ${sql.join(list, sql`, `)} FROM ${sql.identifier(table)} AS t
             WHERE t.${sql.identifier(source.owner)} = (SELECT app.tenant_id())
             ORDER BY ${sql.join(
               order.map((c) => sql`t.${c}`),
               sql`, `,
             )}`,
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
      for (const c of all) if (c.isFile) await writeFiles(tx, table, c.name, source);
    };

    /** One at a time: all of a restaurant's photos would not fit in the server's memory. */
    const writeFiles = async (tx: Tx, table: string, column: string, source: Source) => {
      const mine = sql`t.${sql.identifier(source.owner)} = (SELECT app.tenant_id())`;
      const from = sql`FROM ${sql.identifier(table)} AS t WHERE ${mine}`;
      const { rows } = await tx.execute<{ id: string }>(sql`SELECT t.id ${from} ORDER BY t.id`);
      for (const { id } of rows) {
        const found = await tx.execute<{ bytes: Buffer }>(
          sql`SELECT t.${sql.identifier(column)} AS bytes ${from} AND t.id = ${id}`,
        );
        const bytes = found.rows[0]?.bytes;
        if (bytes === undefined) continue;
        // `jpeg` in dk_menu_photos becomes photos/<id>.jpeg.
        add(`${table.replace(/^dk_[a-z0-9]+_/, '')}/${id}.${column}`).push(bytes, true);
        await save();
      }
    };

    /** Reads one database as it was at one moment. */
    const writeAll = (db: Database, sourceOf: (table: string) => Source | undefined) =>
      db.withTenant(
        session,
        async (tx) => {
          await tx.execute(sql`SET LOCAL timezone = 'Asia/Kolkata'`);
          for (const [table, columns] of await listTables(tx)) {
            const source = sourceOf(table);
            if (source !== undefined) await writeTable(tx, table, columns, source);
          }
        },
        { snapshot: true },
      );
    await writeAll(databases.control, (table) =>
      Object.hasOwn(CONTROL_TABLES, table) ? CONTROL_TABLES[table] : undefined,
    );
    await writeAll(databases.data, (table) =>
      Object.hasOwn(LEFT_OUT, table) ? undefined : { owner: 'tenant_id', orderBy: ['id'] },
    );
    zip.end();
    await save();
    return { file, size: (await file.stat()).size };
  } catch (err) {
    await file.close();
    throw err;
  }
}
