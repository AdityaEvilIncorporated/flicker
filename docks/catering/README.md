# Catering (`catering`)

Dock number 22. Table prefix `dk_catering_`. An event from a quote to the last payment. Migrations 2200 to 2219.

Works alone: dishes and prices are typed into the quote. With Menu on they are suggested while typing. Billing and Payments are asked too (see below). When the dock is
off or read-only nothing new is quoted or agreed. Events, sheets and payments stay readable, and what was begun can be
finished: notes, payments, an entry taken back, cancelling.

With several outlets an event belongs to the one that made the quote.

## The quote

- Lines with a price for each guest, a price for a number of things, or no price ("Included"). A date, a place, guests,
  terms and the last day to agree
- **A draft can be edited until it is sent. After that every change is a new version**, and no version that was sent is
  ever changed. The database refuses it too
- Only the newest version that was sent can be agreed to. An older agreement counts until the new one is agreed
- The sums come from the money package. GST is chosen for each quote, and only by a restaurant that gave a GST number.
  Billing tells us when it is under the composition scheme (`readRegime`), and then no GST can be quoted or sent. When
  nobody told Billing, the screen says what to choose, and nothing is chosen in advance
- **A quote is not a bill or a tax invoice**, and says so. It has no service charge and no discount

Notes for the kitchen are not part of a version. Only staff see them, and they can change on any day.

## The customer's page

`#/d/catering/quote/<place>/<event>` in the diner app, without a sign-in. `<event>` is 80 random bits. The page shows
this one event and nothing of others. The customer agrees, or asks for a change, at most 5 times for a version. The
typed name and the time are kept.

Staff send the link themselves through WhatsApp, or copy it. Each look at the customer's number is logged.

## Money

**Nothing is charged here.** Staff note what they received, and the balance is the agreed total less the payments. A
wrong entry is never deleted: it is taken back with a reason and stays in the list. Money given back is an entry too.
Cancelling needs a reason, which only staff see, and the screen says what the customer has paid.

**Cash is in the drawer.** Catering tells Payments (`recordCash`), and Shifts counts it at the device where it was noted.
Taken back, it leaves the drawer where it was counted. Cash that moved on an earlier day is not added to the drawer of
today. Without Payments or Shifts nobody counts it. It is in no sum of sales, and not in Reports or Accounts.

## Who may what

| | Owner, manager | Cashier | Kitchen, waiter |
|---|---|---|---|
| Write, send, change or cancel a quote | yes | | |
| See events, note a payment | yes | yes | |
| Give money back, take an entry back | yes | | |
| See the sheets, which have no prices | yes | yes | yes |

Deleting a customer empties their name, words and places here. Their page is gone, and the amounts stay.

## Routes, under `/api/docks/catering`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`.

| Route | |
|---|---|
| `GET /events?month=`, `/day?day=`, `/events/:id`, `/form` | The month, one day, one event, what a new quote starts with |
| `GET /sheets`, `/sheets/:id` | Without prices |
| `POST /events`, `/events/:id/versions`, `/events/:id/send` | |
| `POST /events/:id/notes`, `/cancel`, `/link` | |
| `POST /events/:id/payments`, `/events/:id/payments/:paymentId/undo` | |

The customer's are under `/api/public/<place>/docks/catering`: `GET /events/:event`, `POST /agree`, `POST /change`.

## Before a real restaurant uses it

An accountant has to say which GST rate an event gets, and what paper an advance needs. Neither was checked.

## Not here yet

- A bill or tax invoice for the event. Staff make it in the way they do today
- Paying on the customer's page
- A new address for one event's page, if somebody else got hold of it
- Stock and recipes for an event
- Working without internet. The screens say that there is none

Run the tests with `node tools/dock-matrix-test/run.mjs catering`.
