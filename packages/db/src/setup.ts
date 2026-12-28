import pg from 'pg';

export const DATABASES = ['flicker_control', 'flicker_data'] as const;

/**
 * owner: runs migrations and owns the tables. app: the API. auth: sign-in.
 * jobs: background work. admin: the admin panel, on the control database only. None can skip row rules, the owner included.
 */
export const ROLES = {
  flicker_owner: { statement_timeout: '0', idle_in_transaction_session_timeout: '60s' },
  flicker_app: { statement_timeout: '10s', idle_in_transaction_session_timeout: '15s' },
  flicker_auth: { statement_timeout: '10s', idle_in_transaction_session_timeout: '15s' },
  flicker_admin: { statement_timeout: '10s', idle_in_transaction_session_timeout: '15s' },
  flicker_jobs: { statement_timeout: '60s', idle_in_transaction_session_timeout: '60s' },
} as const;
export type RoleName = keyof typeof ROLES;

/**
 * Creates the roles and the two empty databases. Safe to run again. Needs a login that may create
 * roles and databases, not a superuser. Roles start without a password, so they cannot sign in
 * over the network until one is set through the vault.
 */
export async function setup(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext('flicker setup'))`);
    for (const [role, settings] of Object.entries(ROLES)) {
      const { rows } = await client.query<{ unsafe: boolean }>(
        `SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication AS unsafe
           FROM pg_roles WHERE rolname = $1`,
        [role],
      );
      if (rows[0]?.unsafe) throw new Error(`${role} already exists with too many rights`);
      if (!rows[0]) await client.query(`CREATE ROLE ${role} LOGIN NOINHERIT`);
      for (const [name, value] of Object.entries(settings)) {
        await client.query(`ALTER ROLE ${role} SET ${name} = '${value}'`);
      }
    }
    const { rows } = await client.query<{ super: boolean }>(
      'SELECT rolsuper AS super FROM pg_roles WHERE rolname = current_user',
    );
    const isSuper = rows[0]?.super;
    try {
      // Handing a database to a role needs the right to act as it, held only for this step.
      if (!isSuper) await client.query('GRANT flicker_owner TO CURRENT_USER WITH SET TRUE');
      for (const name of DATABASES) {
        const found = await client.query<{ owner: string }>(
          'SELECT datdba::regrole::text AS owner FROM pg_database WHERE datname = $1',
          [name],
        );
        const owner = found.rows[0]?.owner;
        if (!owner) {
          await client.query(`CREATE DATABASE ${name} OWNER flicker_owner TEMPLATE template0`);
        } else if (owner !== 'flicker_owner') {
          throw new Error(`${name} already exists and belongs to someone else`);
        }
      }
    } finally {
      if (!isSuper) await client.query('REVOKE flicker_owner FROM CURRENT_USER');
    }
  } finally {
    await client.end();
  }
}
