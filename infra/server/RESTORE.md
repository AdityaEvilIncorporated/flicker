# Getting everything back

For the day the server is lost, or its data is. The owner runs these on the Mac, and an agent may read along. It takes about half an hour. Nothing here deletes the old data: databases that are there now are kept under another name until part D.

**What comes back:** everything up to the last good backup, at most six hours old if the alarm was quiet. **What does not:** what was entered after it and had already reached the server. What tills saved without internet and have not sent yet, they send once the server answers.

**Tried** word for word on empty practice machines, with stand-ins for Google and Cloudflare. Not tried against Google itself: A2 to A4, and fetching from the real bucket.

Open the vault with `flicker-unlock`. In the same Terminal window go to `~/Flicker/repo`, on the newest release, and set the lines at the start of part A and at "Settings the scripts need" in `docs/LAUNCH.md`. If the vault is lost too, `flicker/auth` is gone with it, and everyone with an authenticator needs a new one. The private backup key is on the paper: type it after `read -rs K`, then `printf '%s' "$K" | sh scripts/secret.sh put flicker/backup-private-key`.

## Which case is it?

`bash scripts/release/server.sh status`

- **It answers, and `postgresql@16-main` is active:** the machine is fine and only the data is wrong. Go to B.
- **It does not answer, or Postgres is not active and does not come back:** try once to start the machine again, as below, and wait two minutes. If that does not help, go to A.

```bash
gcloud compute instances reset flicker --project "$FLICKER_PROJECT" --zone asia-south1-a
```

## A. A new machine

1. If you need the old machine's last hours, stop here and ask an agent: its disk may still be readable.
2. Stop the old one. It must not run beside the new one: both would answer visitors. If it no longer exists, skip 2 and 3.
   `gcloud compute instances stop flicker --project "$FLICKER_PROJECT" --zone asia-south1-a`
3. Give it another name. Its disk stays, and costs about Rs 100 a month until you delete it.
   `gcloud compute instances set-name flicker --new-name=flicker-old --project "$FLICKER_PROJECT" --zone asia-south1-a`
4. Make a new one. What still exists, such as the bucket, is left as it is. Type `create`. Ends with "Made".
   `FLICKER_MACHINE=e2-medium bash infra/cloud/create.sh`
5. `bash scripts/release/server.sh setup`. Type `go live`. Ends with "Ready".
6. `bash scripts/release/server.sh settings`. Type `go live`. Ends with "Settings saved".

Do **not** run `install`. It would open an empty server to everybody. Part B installs the release too.

## B. Put the backup in place

1. If the machine is the old one, bring its setup up to date: `bash scripts/release/server.sh setup`. Type `go live`. Ends with "Ready".
2. `bash scripts/release/server.sh restore` lists the backups. Take the newest from **before** the trouble began. The times are UTC: add 5:30 for India.
3. `bash scripts/release/server.sh restore 2026-12-28T11-00-00Z`, with the name you chose. Type `go live`.
4. If the server has databases, it shows what is in them and asks for the name of each. Read the lines first: is this really what you want to replace? Type each name to go on. Anything else stops, and nothing is changed.
5. Wait. The server is closed from "Stopping the server" on. It ends with these lines, in this order:

   ```text
   512 customers deleted again. Known are deletions until 2026-12-28T17:55:02.120Z
   The copy is good
   Running <the version>
   Making the first backup
   The data in use is the backup 2026-12-28T11-00-00Z. It runs.
   ```

   Note the time after "until". On a server that had databases, the last line also gives the names under which they are kept.

The last line always says which data is in use. If the connection broke, the restore goes on by itself: wait five minutes, then `server.sh status` shows that line after "Last restore".

**If it ends with the old databases:** something went wrong before "Starting", it has put them back, and the server runs with them. Read the first problem it names. A damaged backup: take the one before. "Not enough disk": part D, if an earlier restore left something. If it says that putting them back failed, nothing is lost, but ask an agent.

**If it ends with "The data in use is the backup", but not all is well:** the restore itself worked, so do not repeat it. The old databases do not come back by themselves from "Starting" on, because tills may already have sent what they saved. The line before says what is wrong. Not healthy: the release, so look there or install another one with `server.sh install`. The tunnel: its token or Cloudflare.

**If it says "An earlier restore was cut off here":** the machine went down in the middle. The server stays closed, because what is in it is only half there. The old databases are safe under their other names, and part D refuses to drop them until a restore has worked. Do B3 again.

## C. Before you tell anyone that it works

1. `bash scripts/release/server.sh status`. "Last good backup" is a few minutes old. After five minutes, "Backup alarm" says `{"ok":true}`.
2. `node scripts/release/smoke.mjs --launch <the four real addresses, the public site first>`. Expect "All good on 4 addresses".
3. Sign in yourself. Everybody who signs in by email has to sign in again.
4. **Devices and staff, for every restaurant.** Whatever was changed after the backup is as it was before: a device that was removed works again, an old PIN too. A device added after the backup has to be set up again.
5. **Customers deleted after the time you noted in B5** are back. If the old databases were kept, an agent can read from their activity log who that was (`customer.deleted`). Delete them again.
6. Tell each restaurant from when to when its entries are missing.

## D. When all is well, a few days later

The old databases still hold customers who asked to be deleted since. Do not keep them longer than you need.

1. `bash scripts/release/server.sh drop-old`. Type `go live`, then the name of each one. They cannot come back.
2. If you made a new machine: in Google Cloud, Compute Engine, delete `flicker-old` after turning off its deletion protection, and then its disk under Disks.
