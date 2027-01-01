# Backup and restore

Every six hours both databases are saved into one new folder, encrypted before anything reaches the disk. The server holds only the public half of the key, so it can make backups and cannot read them. All are kept for a week, then the last of each India day for five weeks. That is the server's disk. The bucket keeps every backup for 28 days, and Google can bring a deleted one back for 7 more, so there too the last trace is gone after five weeks.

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

## Who was deleted

A backup made before a customer was deleted still holds them. So the ids of everybody deleted, with the restaurant and the time but no name or number, are also kept outside the database:

- **When:** every 5 minutes `backup deleted` writes the whole list again if somebody was deleted since the last one, encrypted like a backup, and it is copied to the bucket. Every backup writes one as well. Each is a new file in the folder `deleted`, next to the backups.
- **How long:** in the bucket 60 days, longer than any backup. On the server like the backups.
- **What can still be lost:** if the server is lost, whoever was deleted in its last minutes, before the copy, is back. The restore says until when it knows.
- **If a customer gets another personal field**, empty it in `deleteAgain` in `src/deleted.ts` too. A test compares the two ways of deleting.

## When backups stop

After a run that worked to the end, the copy to the bucket included, the service notes the time in `/var/lib/flicker-status`. The API reads only that time. `/api/health/backups` answers 503 once the last good backup is older than 13 hours (two turns failed, up to six tries), or the last good list of deleted customers is older than 20 minutes (three or more failed). UptimeRobot then emails the owner. It goes by age, so it also notices a timer that no longer runs. `server.sh status` says which of the two it is, and `journalctl -u flicker-backup -n 50` or `-u flicker-deleted` on the server says why.

## What the screens show

After every run of `flicker-backup`, failed ones too, `infra/server/note-backup.mjs` adds a line to `/var/lib/flicker-status/runs`: the time and `ok` or `failed`. The last ten are kept. Owners see the last good backup and the last five runs under "Download my data", and the admin panel shows the same under Health. Both say so once the last good one is more than a day old. A server set up before this needs `server.sh setup` once more, or only the last good time is shown.

## Restore, and test that it works

**The real server: follow `infra/server/RESTORE.md`.** This part is the monthly test. Both use the same command underneath, `backup restore`. `backup check` with the same folder only looks whether the key fits and no file is damaged. Run the test once a month and after every change to the databases, on a computer that is not the server.

1. Start an empty Postgres 16. It refuses a server that already holds Flicker data. Not an Alpine image: it cannot store the text setting `C.UTF-8`, so a good backup ends with "Do not use this copy". The one that the project's tests use works. `pg_restore` must be version 16 as well.
2. Get the backup's folder and the whole folder `deleted`, side by side. From the bucket: `gcloud storage cp -r gs://<bucket>/2026-12-28T12-00-00Z gs://<bucket>/deleted /path/to/`. Take `deleted` from the bucket on the day of the restore, also if you already have the backup.
3. Set `FLICKER_RESTORE_URL` to its superuser address and `FLICKER_BACKUP_PRIVATE_KEY` from the vault.
4. `pnpm --filter @flicker/backup backup restore /path/to/2026-12-28T12-00-00Z`

It ends with "The copy is good" only if every row, right, row rule, key and setting is as it was, and a change goes through in every table that the app may change. Anything else is listed as a problem.

Two things only look like a problem, and the check knows both. Postgres can write a rule with other brackets after a restore, so rules are compared by what they mean. And some tables refuse a change that changes nothing, such as an expense that can only be taken back: that counts as tried when a trigger of that table refuses it with `insufficient_privilege`. `apps/api/test-cafe/restore.test.ts` restores a made-up restaurant with every feature. It fails when a new feature refuses in another way, or has a table without a row in it.

Customers deleted after the backup are deleted again, and the activity log gets a new entry for each. The command says how many, and until when deletions are known. From before the first row is loaded until this is done, none of Flicker's logins can sign in, only the superuser. A restore that breaks off leaves it so. Here, throw the test server away and start again. On the real server, `flicker restore` puts the old databases back. If the list is missing, cannot be read or is older than the backup, nothing is restored. Get the folder from the bucket again. If one file there is damaged, take it out of your copy: every newer list repeats what it held.

No database role needs a password: on the server, Postgres asks Linux who is calling. Everybody who signs in by email signs in again: sign-ins and codes are left out, so that one which has ended does not come back. The list is `LEFT_OUT` in `src/backup.ts`.

If this program is ever lost, the files still open with the standard tools: `age --decrypt -i KEYFILE flicker_data.dump.age | pg_restore --list`.
