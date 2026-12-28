import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { ROLES } from '../setup';

const TENANT_RULE = '(tenant_id = ( SELECT app.tenant_id() AS tenant_id))';
const TENANT_FUNCTION = `RETURN (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid`;

export interface RuleExceptions {
  /** Tables that hold no restaurant's data, as `schema.table`. */
  shared?: readonly string[];
  /** Sequences that restaurants may share, as `schema.sequence`. Never bill or order numbers. */
  sequences?: readonly string[];
  /** Row rules that are deliberately not the standard one, as `schema.table.policy`. */
  policies?: readonly string[];
}

/** Every exception in the restaurant database, each made on purpose. */
export const DATA_EXCEPTIONS = {
  shared: ['app.schema_migrations'],
  policies: ['public.public_codes.holder_of_code'],
} as const satisfies RuleExceptions;

/**
 * Looks at every table in the database, so a new one cannot be forgotten, and returns
 * each way one restaurant could reach another's rows. Empty means none found.
 */
export async function separationProblems(
  client: pg.Client,
  { shared = [], sequences = [], policies = [] }: RuleExceptions = {},
): Promise<string[]> {
  const list = async (query: string, values: unknown[] = []) =>
    (await client.query<{ problem: string }>(query, values)).rows.map((r) => r.problem);

  const tables = `
    WITH t AS (
      SELECT c.oid, n.nspname || '.' || c.relname AS name, c.relkind, c.relowner, c.relacl,
             c.relrowsecurity AND c.relforcerowsecurity AS forced,
             a.attnum AS tenant, a.attnotnull AND a.atttypid = 'uuid'::regtype AS solid
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
       WHERE c.relkind IN ('r', 'p', 'm', 'f')
         AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'
    )`;

  return [
    ...(await list(
      `${tables}
       SELECT name || ': has no tenant_id' AS problem FROM t
        WHERE tenant IS NULL AND NOT name = ANY ($1)
       UNION ALL SELECT name || ': tenant_id must be uuid NOT NULL' FROM t WHERE NOT solid
       UNION ALL SELECT name || ': row rules are not forced' FROM t
        WHERE NOT forced AND (tenant IS NOT NULL OR NOT name = ANY ($1))
       UNION ALL SELECT name || ': listed as shared but has tenant_id' FROM t
        WHERE tenant IS NOT NULL AND name = ANY ($1)
       UNION ALL SELECT name || ': this kind of table cannot have row rules' FROM t
        WHERE relkind IN ('m', 'f')`,
      [shared],
    )),
    ...(await list(
      `SELECT schemaname || '.' || tablename || '.' || policyname || ': not the standard row rule' AS problem
         FROM pg_policies
        WHERE permissive = 'PERMISSIVE'
          AND (coalesce(qual, $1) <> $1 OR coalesce(with_check, $1) <> $1
               OR (qual IS NULL AND with_check IS NULL))
          AND NOT schemaname || '.' || tablename || '.' || policyname = ANY ($2)`,
      [TENANT_RULE, policies],
    )),
    // A shared unique key tells one restaurant what another one has.
    ...(await list(
      `${tables}
       SELECT name || ': unique key without tenant_id: ' || i.indexrelid::regclass AS problem
         FROM t JOIN pg_index i ON i.indrelid = t.oid
        WHERE (i.indisunique OR i.indisexclusion) AND tenant IS NOT NULL
          AND NOT tenant = ANY ((i.indkey::int2[])[0:i.indnkeyatts - 1])`,
    )),
    // Foreign keys skip row rules, so they must compare tenant_id too.
    ...(await list(
      `${tables}
       SELECT t.name || ': link without tenant_id: ' || k.conname AS problem
         FROM t JOIN pg_constraint k ON k.conrelid = t.oid AND k.contype = 'f'
         JOIN t AS target ON target.oid = k.confrelid
        WHERE target.tenant IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM unnest(k.conkey, k.confkey) AS pair (here, there)
                           WHERE pair.here = t.tenant AND pair.there = target.tenant)`,
    )),
    // One counter for all restaurants shows each how busy the others are.
    ...(await list(
      `SELECT n.nspname || '.' || c.relname || ': counter shared by all restaurants' AS problem
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'S' AND NOT n.nspname || '.' || c.relname = ANY ($1)`,
      [sequences],
    )),
    ...(await list(
      `${tables}
       SELECT DISTINCT t.name || ': ' || g.privilege_type || ' given to '
              || CASE g.grantee WHEN 0 THEN 'everyone' ELSE g.grantee::regrole::text END AS problem
         FROM t, LATERAL (
           SELECT * FROM aclexplode(t.relacl)
           UNION ALL SELECT x.* FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = t.oid
         ) g
        WHERE g.grantee <> t.relowner
          AND (g.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
               OR g.grantee = 0 OR NOT g.grantee::regrole::text = ANY ($1))`,
      [Object.keys(ROLES)],
    )),
    // Every row rule rests on this function, so its body must be the known one.
    ...(await list(
      `SELECT 'app.tenant_id(): not the known definition' AS problem
        WHERE pg_get_function_sqlbody(to_regprocedure('app.tenant_id()')) IS DISTINCT FROM $1
       UNION ALL
       SELECT p.oid::regprocedure || ': may change the restaurant'
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prokind IN ('f', 'p')
          AND pg_get_functiondef(p.oid) ~* 'set_config|set\\s+((local|session)\\s+)?"?app\\.'`,
      [TENANT_FUNCTION],
    )),
    ...(await list(
      `SELECT p.oid::regprocedure || ': runs with its owner''s rights' AS problem
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')`,
    )),
    ...(await list(
      `SELECT rolname || ': has too many rights' AS problem FROM pg_roles r
        WHERE rolname LIKE 'flicker\\_%'
          AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
               OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid))
       UNION ALL
       SELECT m.member::regrole || ': can act as ' || m.roleid::regrole
         FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
        WHERE r.rolname LIKE 'flicker\\_%' AND (m.inherit_option OR m.set_option)`,
    )),
  ];
}

/** Compares Drizzle's tables with the real ones, because the migrations are written by hand. */
export async function schemaDrift(client: pg.Client, tables: PgTable[]): Promise<string[]> {
  const problems: string[] = [];
  for (const table of tables) {
    const { name, schema, columns } = getTableConfig(table);
    const { rows } = await client.query<{ col: string }>(
      `SELECT attname || ' ' || format_type(atttypid, atttypmod)
              || CASE WHEN attnotnull THEN ' not null' ELSE '' END AS col
         FROM pg_attribute
        WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped`,
      [`${schema ?? 'public'}.${name}`],
    );
    const real = new Set(rows.map((r) => r.col));
    const written = new Set(
      columns.map((c) => {
        const type = c.getSQLType();
        return `${c.name} ${type}${c.notNull ? ' not null' : ''}`;
      }),
    );
    for (const c of written) if (!real.has(c)) problems.push(`${name}: only in Drizzle: ${c}`);
    for (const c of real) if (!written.has(c)) problems.push(`${name}: only in the database: ${c}`);
  }
  return problems;
}
