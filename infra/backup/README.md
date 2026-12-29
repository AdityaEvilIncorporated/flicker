# Backup and restore

Every six hours both databases are saved into one new folder, encrypted before anything reaches the disk. The server holds only the public half of the key, so it can make backups and cannot read them. All are kept for a week, then the last of each India day for five weeks.

`infra/server` (T-021) runs this on the server: the timer, the Linux user, signing in to Postgres without a password, and copying finished folders to the cloud bucket. It has not run on a real server yet, and the bucket waits for the owner's Google account. Until the copying works, a backup is lost together with its machine.

## Set up, once

Needs `pg_dump` and `pg_restore` of the server's version of Postgres or newer (Mac: `brew install libpq`, then put it on the `PATH`).

1. Make the key, which goes straight into the vault. The public half is shown; it is not a secret.
   `pnpm --silent --filter @flicker/backup backup key | sh scripts/secret.sh put flicker/backup-private-key`
   Save the public half too, all of it from `age1`, which is no secret:
   `printf '%s' '<public half>' | sh scripts/secret.sh put flicker/backup-public-key`
2. The owner writes the private half on paper and keeps it away from the computer. Without it no backup can ever be read.
3. After `db:setup`, make the login that backups use: `pnpm --filter @flicker/backup backup role`, with `FLICKER_SUPERUSER_URL`. `flicker_backup` can read every restaurant and cannot change a table. The API cannot act as it. Guard it like the superuser: it reads everything, and it could fill the disk with large objects. On the server, installing a release does this.
4. Give the service these settings:

| Setting | What |
|---|---|
| `FLICKER_BACKUP_CONTROL_URL`, `FLICKER_BACKUP_DATA_URL` | The two databases as `flicker_backup` |
| `FLICKER_BACKUP_PUBLIC_KEY` | Starts with `age1` |
| `FLICKER_BACKUP_DIR` | A folder only this service can read. Pruning deletes only backup folders in it |

Make one now: `pnpm --filter @flicker/backup backup run`.

## Restore, and test that it works

The test and the real thing are the same command. Run the test once a month and after every change to the databases, on a computer that is not the server.

1. Start an empty Postgres 16. It refuses a server that already holds Flicker data.
2. Set `FLICKER_RESTORE_URL` to its superuser address and `FLICKER_BACKUP_PRIVATE_KEY` from the vault.
3. `pnpm --filter @flicker/backup backup restore /path/to/2026-12-28T12-00-00Z`

It ends with "The copy is good" only if every row, right, row rule, key and setting is as it was, and a change goes through in every table that the app may change. Anything else is listed as a problem.

After a real restore, go through devices and staff before opening: a device removed or a PIN changed after the backup works again as it did then. A customer deleted after the backup is back too: delete them again. If the old database can still be read, its activity log lists them as `customer.deleted`. No database role needs a password: on the server, Postgres asks Linux who is calling. Everybody who signs in by email signs in again: sign-ins and codes are left out, so that one which has ended does not come back. The list is `LEFT_OUT` in `src/backup.ts`.

If this program is ever lost, the files still open with the standard tools: `age --decrypt -i KEYFILE flicker_data.dump.age | pg_restore --list`.
