import { DATABASES } from '@flicker/db';
import { withClient } from './postgres';

export const BACKUP_ROLE = 'flicker_backup';

/**
 * Makes the one login that may read every restaurant's rows, because a backup must hold them all.
 * It cannot change a table, and the API and its jobs cannot act as it. Safe to run again. Needs the
 * superuser. It starts without a password, like the other roles.
 */
export async function createBackupRole(url: string): Promise<void> {
  await withClient(url, async (c) => {
    const { rowCount } = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [BACKUP_ROLE]);
    if (rowCount === 0) await c.query(`CREATE ROLE ${BACKUP_ROLE} LOGIN`);
    await c.query(`ALTER ROLE ${BACKUP_ROLE} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
                     BYPASSRLS CONNECTION LIMIT 6`);
    await c.query(`ALTER ROLE ${BACKUP_ROLE} SET default_transaction_read_only = on`);
    await c.query(`GRANT pg_read_all_data TO ${BACKUP_ROLE} WITH INHERIT TRUE, SET FALSE`);
    for (const name of DATABASES) {
      await c.query(`GRANT CONNECT ON DATABASE ${name} TO ${BACKUP_ROLE}`);
    }
  });
}
