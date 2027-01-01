# Staff (`staff`)

Dock number 12. Table prefix `dk_staff_`. Who came and left, who works when, and the tips.

Works alone. It keeps no location and works out no pay. When it is off nobody can check in, and old hours
and tips stay readable.

## Rules

- Somebody checks in as themselves, with their PIN, and shows that they are in the restaurant: on a device
  a manager chose for it, or with the code they scanned there
- The code changes every 30 seconds and is taken for two minutes after it first showed, so that there is
  time to enter a PIN. Only a locked check-in device gets it. Each restaurant has a secret of its own
- The printed code is off at first, and lasts a day. Anybody can pass on a photo of it. Somebody in the
  restaurant who sends the changing code on at once gets round that one too: the owner sees who is there
- A phone has to be set up as a device of the restaurant once. Then it asks for a name and PIN
- Nobody has two stays at the same time. After 16 hours without a check-out a stay no longer counts as
  being here, and has no hours until a manager says when they left
- A manager adds, changes or removes an entry with a reason. Every state it had stays in
  `dk_staff_changes`, which the database never lets anyone change or delete
- A file is read on the manager's device. Only names, days and times go to the server. An entry at a time
  that is already there, or was removed, is left out, so the same file twice adds nothing
- Staff see a roster only once it is published, and only their own shifts. Days that are over stay as
  they are
- A day's tips are shared to the last paisa. The server works them out again and refuses a split that
  was made from old hours. A new split keeps the old one
- With several outlets, hours, rosters, tips and check-in devices belong to one. Somebody who works at all of
  them checks out wherever they are, and never has two stays at a time, whichever outlets they are at

## Without internet

Checking in and out is saved on the device and arrives once, judged by the time it was made. What cannot
be, such as a code that was too old, waits for a manager. The rest needs the server.

## Addresses, under `/api/docks/staff`

`GET /mine` and `POST /checks` are for everyone, about themselves. All others need `staff.manage`.

| Address | |
|---|---|
| `GET /here` | here, late, later, absent, left, and who did not check out |
| `GET /days?day=`, `GET /hours?month=` | entries of a day, hours of a month |
| `GET /entries/:id`, `POST /entries`, `POST /entries/:id/fix`, `/remove` | one entry with its history |
| `GET /file-names`, `POST /file` | names matched before, and up to 1,500 entries from a file |
| `GET /roster?week=`, `POST /roster/shifts`, `/shifts/:id`, `/copy`, `/publish` | a week from its Monday |
| `GET /tips?day=`, `POST /tips` | the split of a day |
| `GET /points`, `POST /points/:id`, `GET /printed` | check-in devices, and today's printed code |

`GET /api/locked/device/staff/code` gives the code to a locked check-in device.

## For other docks

`staff.records` (`packages/schemas/src/docks/staff.ts`): `listHours` and `listTips`, for who may see reports.
