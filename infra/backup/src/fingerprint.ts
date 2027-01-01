import pg from 'pg';

/** Everything a restore must bring back, in a form that two databases can be compared by. */
export interface Fingerprint {
  /** Rows in each table, and a sum over their contents. */
  readonly rows: Record<string, { readonly count: string; readonly sum: string }>;
  /** Owners, rights, row rules, keys, triggers, functions and settings, one line each. */
  readonly rules: readonly string[];
}

const OURS = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'`;

/** One line for each right somebody has. An unset list means Postgres's default for that kind. */
const rights = (what: {
  label: string;
  from: string;
  where: string;
  list: string;
  kind: string;
  owner: string;
}) => `
  SELECT ${what.label} || ': ' || g.privilege_type || ' to '
         || CASE g.grantee WHEN 0 THEN 'everyone' ELSE g.grantee::regrole::text END
         || CASE WHEN g.is_grantable THEN ' and may pass it on' ELSE '' END
    FROM ${what.from},
         LATERAL aclexplode(coalesce(${what.list}, acldefault('${what.kind}', ${what.owner}))) g
   WHERE ${what.where}`;

const TABLES = `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace`;
const FUNCTIONS = `pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace`;
const TABLE_NAME = `'table ' || n.nspname || '.' || c.relname`;
const IS_TABLE = `c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${OURS}`;

const RULES = [
  // Tables: owner, row rules, rights.
  `SELECT ${TABLE_NAME} || ': kind ' || c.relkind::text || ', owner ' || c.relowner::regrole
          || ', row rules ' || c.relrowsecurity || ', forced ' || c.relforcerowsecurity
     FROM ${TABLES} WHERE ${IS_TABLE}`,
  rights({
    label: TABLE_NAME,
    from: TABLES,
    where: IS_TABLE,
    list: 'c.relacl',
    kind: 'r',
    owner: 'c.relowner',
  }),
  `SELECT ${TABLE_NAME} || '.' || a.attname || ': ' || format_type(a.atttypid, a.atttypmod)
          || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
          || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
     FROM ${TABLES} JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE ${IS_TABLE}`,
  `SELECT ${TABLE_NAME} || '.' || a.attname || ': ' || g.privilege_type || ' to '
          || CASE g.grantee WHEN 0 THEN 'everyone' ELSE g.grantee::regrole::text END
     FROM ${TABLES} JOIN pg_attribute a ON a.attrelid = c.oid, LATERAL aclexplode(a.attacl) g
    WHERE ${IS_TABLE}`,
  `SELECT 'row rule ' || schemaname || '.' || tablename || '.' || policyname || ': ' || permissive
          || ' ' || cmd || ' to ' || roles::text || ' using ' || coalesce(qual, '-')
          || ' check ' || coalesce(with_check, '-')
     FROM pg_policies`,
  // Keys, links and checks, and whether each was ever verified.
  `SELECT 'constraint ' || n.nspname || '.' || coalesce(c.relname, '') || '.' || k.conname || ': '
          || pg_get_constraintdef(k.oid) || CASE WHEN k.convalidated THEN '' ELSE ' unverified' END
     FROM pg_constraint k JOIN pg_namespace n ON n.oid = k.connamespace
     LEFT JOIN pg_class c ON c.oid = k.conrelid WHERE ${OURS}`,
  `SELECT 'index ' || pg_get_indexdef(i.indexrelid)
          || CASE WHEN i.indisvalid AND i.indisready THEN '' ELSE ' broken' END
     FROM ${TABLES} JOIN pg_index i ON i.indrelid = c.oid WHERE ${OURS}`,
  `SELECT 'trigger ' || pg_get_triggerdef(t.oid) || ', state ' || t.tgenabled::text
     FROM ${TABLES} JOIN pg_trigger t ON t.tgrelid = c.oid WHERE NOT t.tgisinternal AND ${OURS}`,
  // Functions.
  `SELECT 'function ' || p.oid::regprocedure || ': owner ' || p.proowner::regrole || ', '
          || md5(CASE WHEN p.prokind = 'a' THEN '' ELSE pg_get_functiondef(p.oid) END)
     FROM ${FUNCTIONS} WHERE ${OURS}`,
  rights({
    label: `'function ' || p.oid::regprocedure`,
    from: FUNCTIONS,
    where: OURS,
    list: 'p.proacl',
    kind: 'f',
    owner: 'p.proowner',
  }),
  // Schemas, defaults for new objects, extensions.
  `SELECT 'schema ' || n.nspname || ': owner ' || n.nspowner::regrole FROM pg_namespace n
    WHERE ${OURS}`,
  rights({
    label: `'schema ' || n.nspname`,
    from: 'pg_namespace n',
    where: OURS,
    list: 'n.nspacl',
    kind: 'n',
    owner: 'n.nspowner',
  }),
  `SELECT 'default rights of ' || d.defaclrole::regrole || ' in '
          || coalesce(n.nspname, 'every schema') || ' for ' || d.defaclobjtype::text || ': '
          || coalesce((SELECT string_agg(x::text, ' ' ORDER BY x::text)
                         FROM unnest(d.defaclacl) x), 'none')
     FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace`,
  `SELECT 'extension ' || extname || ' ' || extversion FROM pg_extension`,
  // The database itself and what is set for it.
  `SELECT 'database: owner ' || d.datdba::regrole || ', ' || pg_encoding_to_char(d.encoding)
          || ', ' || d.datcollate || ', ' || d.datctype
     FROM pg_database d WHERE d.datname = current_database()`,
  rights({
    label: `'database'`,
    from: 'pg_database d',
    where: 'd.datname = current_database()',
    list: 'd.datacl',
    kind: 'd',
    owner: 'd.datdba',
  }),
  `SELECT 'setting for ' || CASE s.setdatabase WHEN 0 THEN 'any database' ELSE 'this database' END
          || ' and ' || CASE s.setrole WHEN 0 THEN 'any role' ELSE s.setrole::regrole::text END
          || ': ' || v
     FROM pg_db_role_setting s, LATERAL unnest(s.setconfig) v
    WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
      AND (s.setrole = 0 OR s.setrole::regrole::text LIKE 'flicker\\_%')`,
  // Our roles, and who can act as whom.
  `SELECT 'role ' || rolname || ': ' || concat_ws(' ',
            CASE WHEN rolcanlogin THEN 'login' END, CASE WHEN rolsuper THEN 'superuser' END,
            CASE WHEN rolbypassrls THEN 'bypassrls' END, CASE WHEN rolcreaterole THEN 'createrole' END,
            CASE WHEN rolcreatedb THEN 'createdb' END, CASE WHEN rolreplication THEN 'replication' END,
            CASE WHEN rolinherit THEN 'inherit' END, 'limit ' || rolconnlimit)
     FROM pg_roles WHERE rolname LIKE 'flicker\\_%'`,
  `SELECT 'member: ' || m.member::regrole || ' of ' || m.roleid::regrole
          || ', inherits ' || m.inherit_option || ', may act as ' || m.set_option
     FROM pg_auth_members m
    WHERE (m.inherit_option OR m.set_option)
      AND (m.member::regrole::text LIKE 'flicker\\_%' OR m.roleid::regrole::text LIKE 'flicker\\_%')`,
];

/**
 * Reads the fingerprint inside the caller's transaction, so that it describes the same moment as
 * a dump made from it. `leftOut` tables are counted as empty, which is what a restore must find.
 */
export async function readFingerprint(
  client: pg.Client,
  leftOut: readonly string[] = [],
): Promise<Fingerprint> {
  // The same row must be written the same way on both servers.
  await client.query(`SET LOCAL timezone = 'UTC'; SET LOCAL datestyle = 'ISO, YMD';
    SET LOCAL intervalstyle = 'postgres'; SET LOCAL extra_float_digits = 1;
    SET LOCAL bytea_output = 'hex'; SET LOCAL search_path = pg_catalog`);
  const rules: string[] = [];
  for (const query of RULES) {
    const { rows } = await client.query<{ line: string }>(`SELECT q.line FROM (${query}) q (line)`);
    rules.push(...rows.map((r) => r.line));
  }
  const { rows: tables } = await client.query<{ schema: string; name: string }>(
    `SELECT n.nspname AS schema, c.relname AS name FROM ${TABLES}
      WHERE c.relkind = 'r' AND ${OURS} ORDER BY 1, 2`,
  );
  const rows: Record<string, { count: string; sum: string }> = {};
  for (const { schema, name } of tables) {
    const key = `${schema}.${name}`;
    if (leftOut.includes(key)) {
      rows[key] = { count: '0', sum: '0' };
      continue;
    }
    const found = await client.query<{ count: string; sum: string }>(
      `SELECT count(*)::text AS count, coalesce(sum(hashtextextended(t::text, 0)), 0)::text AS sum
         FROM ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)} t`,
    );
    rows[key] = found.rows[0] ?? { count: '?', sum: '?' };
  }
  return { rows, rules: rules.sort() };
}

type Word = ' AND ' | ' OR ';
interface Part {
  text: string;
  /** What is inside, when the part is one pair of brackets and nothing else. */
  inside?: { text: string; word: Word | undefined } | undefined;
}

/**
 * The same rule in one form. What was written with BETWEEN, Postgres shows as `((a AND b) AND c)`,
 * and after a dump and restore as `(a AND b AND c)`. So brackets around ANDs go when they stand
 * between ANDs, and the same for OR. Nothing else changes: `(a OR b) AND c` keeps its brackets.
 */
export function sameForm(rule: string): string {
  let at = 0;
  const read = (): { text: string; word: Word | undefined } => {
    let part: Part = { text: '' };
    const parts = [part];
    const words: Word[] = [];
    while (at < rule.length && rule[at] !== ')') {
      const word = ([' AND ', ' OR '] as const).find((w) => rule.startsWith(w, at));
      if (word !== undefined) {
        at += word.length;
        words.push(word);
        part = { text: '' };
        parts.push(part);
      } else if (rule[at] === '(') {
        at += 1;
        const inside = read();
        at += 1;
        part.inside = part.text === '' ? inside : undefined;
        part.text += `(${inside.text})`;
      } else {
        // A text or a name in quotes is taken whole: a bracket or an AND in it means nothing.
        QUOTED.lastIndex = at;
        const piece = QUOTED.exec(rule)?.[0] ?? rule.charAt(at);
        at += piece.length;
        part.text += piece;
        part.inside = undefined;
      }
    }
    const word = words.every((w) => w === words[0]) ? words[0] : undefined;
    const text = parts
      .map((p) => (word !== undefined && p.inside?.word === word ? p.inside.text : p.text))
      .reduce((all, next, n) => all + words[n - 1] + next);
    return { text, word };
  };
  const { text } = read();
  // A bracket too many: not read to its end, so it is compared as it is.
  return at < rule.length ? rule : text;
}
const QUOTED = /'(?:[^']|'')*'|"(?:[^"]|"")*"/y;
/** Only these are shown as conditions with brackets. */
const WITH_CONDITION = /^(?:constraint|index|row rule|trigger) /;

/** What differs between the original and the copy. Empty means nothing does. */
export function differences(original: Fingerprint, copy: Fingerprint): string[] {
  const problems: string[] = [];
  for (const table of new Set([...Object.keys(original.rows), ...Object.keys(copy.rows)])) {
    const a = original.rows[table];
    const b = copy.rows[table];
    if (a === undefined) problems.push(`${table}: only in the copy`);
    else if (b === undefined) problems.push(`${table}: missing`);
    else if (a.count !== b.count) problems.push(`${table}: ${a.count} rows became ${b.count}`);
    else if (a.sum !== b.sum) problems.push(`${table}: same number of rows, different contents`);
  }
  const inOneForm = (rules: readonly string[]) =>
    new Map(rules.map((r) => [WITH_CONDITION.test(r) ? sameForm(r) : r, r]));
  const before = inOneForm(original.rules);
  const after = inOneForm(copy.rules);
  for (const [form, line] of before) if (!after.has(form)) problems.push(`missing: ${line}`);
  for (const [form, line] of after) if (!before.has(form)) problems.push(`added: ${line}`);
  return problems;
}
