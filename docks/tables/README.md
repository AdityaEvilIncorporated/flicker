# Tables (`tables`)

Dock number 5. Table prefix `dk_tables_`. Works alone. When it is off, the floor and past parties can be
read but not changed.

## Words

- A **sitting** is one party's visit, from being seated until a waiter frees the table. It keeps its id
  when the party moves, so orders, calls and issues belong to the sitting and never to a table
- A party can have several tables, the main one first. A table has one party at a time: the database
  makes sure
- After a merge the party that joined has ended, and `mergedSittingIds` of the one that goes on names it

## What a tile shows

Worked out each time in `api/rules.ts`, never stored. When several apply, the first one wins:

| State | When |
|---|---|
| `overdue` | A call nobody took for 2 minutes, or a problem open for 5. Both are settings |
| `ready` | An order is ready |
| `new_order` | An order waits for a waiter to accept it |
| `bill_due` | They asked for the bill, or everything is served and something is unpaid |
| `paid` | They paid, everything is served and nothing is owed |
| `seated` | Anything else with a party. Accepted and preparing orders too |
| `free` | No party. A diner's waiting order or call shows on a free table as well |

Orders and QR ordering are asked for what is open each time. An order that is served and paid is no longer
open, so `api/events.ts` remembers that a party paid. The mark `bill` (`none`, `due`, `paid`) is the
waiter's own. It decides only while no order is known. After a merge, a mark that decided for one of the
parties still counts, whatever the others paid, until a waiter marks the bill again.

## Freeing

`POST /sittings/:id/free` with `{}`. A refusal is `409 { refusal: { reason, ... } }`:

- `unpaid { owedPaise }`: accepted food is unpaid. Get an approval for `tables.close_unpaid` with the
  sitting's id and that amount (leave it out when `owedPaise` is null), then send
  `unpaid: { owedPaise, reason, note, approvalId }`. A manager signed in on a device enters a PIN too
- `owed_changed`: the amount is another one now. Show it, and ask the manager again
- `not_served { orders }`: something paid was not served. Ask, then send `unservedOk: true`
- Drafts and waiting orders do not hold a table. Whoever keeps them clears them on `tables.sitting.ended`

It ends the party's diner visits, also of phones that scanned a table they have left since, and no others.

## Staff routes under `/api/docks/tables`

`orders.take` reads. `tables.serve` (waiter, manager, owner) looks after parties. `tables.manage` (manager,
owner) changes the floor plan. The bodies are in `api/input.ts`. Send the same `X-Record-Id` to retry.

- `GET /`: sections, tables in their fixed order with state and `needsMe`, and the parties. `unknown` names
  a dock that this person may not ask, so what it knows is missing
- `GET /sittings/:id`, `POST /sittings`, and under `/sittings/:id`: `move`, `merge`, `handle`, `guests`,
  `bill`, `free`
- `move` takes `from`, the tables the screen showed, and `to`, all tables they have afterwards. With one
  more or one fewer it adds a table or gives one back
- `POST /tables` adds sections and tables, `PUT /layout` puts all of them in place (`from` is the order
  the screen showed), then `/tables/:id`,
  `/sections/:id`, their `/archive`, `POST /codes` and `POST /tables/:id/code`

## Without internet

A device saves four kinds of record (`offline-bodies.ts`): `tables.sitting.seat`, `move`, `merge` and
`free`. The server takes them in `api/offline.ts`, under the same id and with the same rules as the routes,
so a change that went both ways happens once. They pass by QR too (`ui/records.ts`). `ui/floor/unsent.ts`
draws the last floor with this device's own changes on it.

| It arrives and | Then |
|---|---|
| Others were seated there meanwhile | Saved as one party with them, for someone to check. The guests stay as counted first |
| The party was moved meanwhile | A move or freeing it is held, and a manager can accept. A merge still happens |
| Others were seated there or joined the party since the device looked (`sittings` in the record) | A move or freeing it is held, also when a manager accepts, so nobody is sent away. Do it from the floor when they leave |
| The party joined another meanwhile | It is held. Do it again from the floor |
| Others sit at the table they move to | It is held |
| Freed already, moved there already, one party already | Saved, nothing changes |
| Something is unpaid | Freeing is held, also when a manager accepts. Mark it paid, then accept, or close it from the floor |
| Something was not served | Freeing is held unless the waiter said so. A manager can accept |

Guests, bill marks, problems, the waitlist, reservations and closing unpaid need the internet.

## Practice tables (T-087)

`Practice 1` and `Practice 2`, for trying things out. The owner's setup list opens them at `floor/practice`.

- `POST /practice` puts them out, `POST /practice/end` takes them away once both are free (`table_occupied`).
  They cannot be renamed, moved, archived or given a printed code, and take no name of a real table
- What is practice comes from the table and never from a screen. The database keeps a party's mark equal
  to its table's, so a party never moves or joins between practice and real tables (`practice_apart`)
- The waitlist and reservations never offer or seat them. The floor shows them below the real tables
- `practice` is on the table, the party, `readSitting` and `listTables`. **Leave these out wherever
  tables, guests or money are counted**
- `openPractice` puts them out for QR ordering, or answers with the ones there are

## Asking it from another dock

`tablesCalls` in `packages/schemas/src/docks`. Lock the sitting first (`lockSittings`), then read it.
After a merge the answer names another sitting, and freeing locks only that one. So if the id is not the
one you locked, lock the new id and read again, until they match (`confirmPlace` in `docks/orders`).

- `openSitting` answers with a party that stays until your transaction ends: it takes that lock itself
- `readSitting` by table, asked for a diner about the table they scanned, gives their own party, also after
  it moved. An `event` caller has no visit, so keep the sitting's id from the diner's first request
- What a diner sent before a waiter seated them has no sitting's id. On `tables.sitting.started`, read the
  sitting and give its id to what waits at its tables. Otherwise it stays behind when the party moves
- `reportIssue` saves a problem

## Waitlist, reservations and problems

One row per party expected or waiting, with the customer's id and never their name or number. A party
is waiting from the moment it arrived until it is seated, left or cancelled, and drops off the list
after 24 hours. Deleting a customer empties the notes on their entries, by a trigger the base makes
(`app.forget_with_customer`), so that it also holds after a restore. A table kept for a reservation is a wish: nothing stops others sitting there.

- `GET /guests?day=2027-01-02`: who waits now, and that day's reservations, by the day in India
- `POST /guests`: a walk-in, or a reservation when `bookedFor` is set. Then `/guests/:id/arrive`,
  `/close` (`left`, `no_show`, `cancelled`) and `/seat`
- `GET /issues`, `POST /sittings/:id/issues`, `POST /issues/:id/close`. A problem stays listed after
  its table is freed, until somebody closes it
- The kitchen's screen shows open problems through the `kitchen.board` slot, so only while Kitchen is on

Who may: keeping the lists needs `customers.use`, seating `tables.serve`. Problems are reported with
`orders.take`, read with that or `kitchen.status`, and closed with `tables.serve` or `kitchen.status`.

Run the tests with `node tools/dock-matrix-test/run.mjs tables`.
