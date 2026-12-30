# After a security incident

For the day somebody broke in, data got out, or it looks like it. The owner runs these on the Mac. An agent may read along, but not the logs or the report: they hold private data.

**The limit: tell CERT-In within 6 hours of noticing**, or of being told. India's directions ask for this. What is still unknown can follow later, so send what you have.

**Tried** on a practice machine with made-up logs and a stand-in for Google. **Not tried:** Google itself, the Mac, and more than 100,000 log lines at once.

## The first hour

1. **Write down the time you noticed it**, and how. The 6 hours run from there.
2. **Save the logs.** Open the vault with `flicker-unlock` and go to `~/Flicker/repo`. If there is time, `git pull` on `dev` and `pnpm install --frozen-lockfile`: it needs both once. Set the lines at the start of part A and under "Settings the scripts need" in `docs/LAUNCH.md`. Then give a time well before the trouble began, in India time. Without a second time it goes until now.

   ```bash
   bash scripts/release/server.sh incident 2026-12-30 01:00
   ```

   It changes nothing on the server, which only notes this sign-in like any other. It ends with "Nothing was sent" and shows where the draft and the logs are: a new folder in `~/Flicker/incidents`, which only you can open. If it says the logs are not complete, run it again: both folders stay. If lines are still missing between the first and the last one, that is a finding, because someone may have deleted them. After 5 minutes without an answer it ends by itself, and Ctrl-C ends it earlier; either way there is a draft. If your home folder is itself in git, first set another place: `export FLICKER_INCIDENTS=<folder>`.
3. **Stop the harm.** This need not wait for step 2: use a second window. If somebody is still inside or data still leaves, take the sites off the server. Tills go on offline, and nothing is deleted:

   ```bash
   gcloud compute ssh flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --tunnel-through-iap --command 'sudo systemctl stop flicker-tunnel'
   ```

   The same with `start` brings them back, and so does a restart of the server. Do not delete the server, its disk or a backup, and do not restore yet: they show what happened.
4. **Fill in the report.** `open ~/Flicker/incidents` and open `report.txt` in the newest folder. Replace every `[FILL IN: ...]`, tick what fits and delete the first lines. Say what is a guess.
5. **Send it yourself**, from your own mail program, to `incident@cert-in.org.in`. Check the address first on [CERT-In's site](https://www.cert-in.org.in). By phone: 1800-11-4949. Their [form](https://www.cert-in.org.in/PDF/certinirform.pdf) is optional: an email with the same facts will do. Do not attach the logs. The draft offers them and asks for a safe way.

## Then

- **Tell every restaurant whose data may be affected**: what happened, since when, what you did, and what they should do. They may have to tell their own guests and CERT-In.
- **If personal data got out**, India's data protection rules also want the people concerned and the Data Protection Board told. The rules were notified in November 2025 and their main duties follow 18 months later. Look up what applies that day at [MeitY](https://www.meity.gov.in), and ask a lawyer.
- **Close the way in**, with an agent: new keys in the vault, sign-ins ended, a fixed release. If the data itself was changed: `infra/server/RESTORE.md`, with a backup from before.
- **Keep the folder** until the matter is closed. The bucket keeps a backup for only 28 days, so copy one from before the incident if it may be needed.
- Write to CERT-In again when you know more.

**What to report.** CERT-In's [answers to common questions](https://www.cert-in.org.in/PDF/FAQs_on_CyberSecurityDirections_May2022.pdf) (question 30) name data breaches and leaks, severe attacks such as break-ins, floods and ransomware, and large or repeated ones. The kinds are in Annexure I of the [directions](https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf). If in doubt, report. These pages were read on 30 December 2026.

## The saved logs

One file, encrypted with the backup key, and its checksum beside it. Inside, in this order: the versions and state of the server, who signed in to it, and every log line of that time, as JSON, times in UTC. Lines missing in the middle are noticed, by their numbers; lines missing at either end are not. Not inside: lines of the tunnel program with the address of a failed request, which are never kept, the databases, and what people did in the staff and admin apps, which is in the activity log there.

To read it, with the vault open:

```bash
bash scripts/release/server.sh incident read ~/Flicker/incidents/<folder>/logs.txt.gz.age | less
```

To hand it over, put `> ~/Flicker/incidents/<folder>/logs.txt` in place of `| less`. That copy is not encrypted, so delete it afterwards. Without this program, `age --decrypt -i KEYFILE logs.txt.gz.age | gunzip` does the same.

## Once, today

Save who reports, so that it is in every draft: your name and role, organisation, phone, email and postal address, a line each. Write it in a note, copy it, then:

```bash
pbpaste | sh scripts/secret.sh put flicker/incident-contact
```
