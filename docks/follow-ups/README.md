# Follow-ups (`follow-ups`)

Dock number 17. Table prefix `dk_follow_ups_`. Thank-you, win-back and birthday messages on WhatsApp, and private
feedback. Migrations 1700 to 1719.

Works alone: staff note who was here, or a manager adds guests from a file. With Rewards or Punch card on, a visit
noted there counts here too. When the dock is
read-only nothing is sent, and the guest's page still lets them stop. When it is off nothing is sent either, and
the page is closed: staff can still record the stop in the base's customer record.

## Who gets a message

- **Only guests who agreed**, in the base's record (`customer_consents`). This dock keeps no second answer
- A yes is taken on a device of the restaurant, or comes with a file whose row says Yes under Agreed
- **A stop beats everything.** Guests stop on their own page, staff can do it for them. A file never undoes it, and
  a yes in a file counts only for somebody who was never asked
- Nothing is switched on until a manager does it
- **At most one message a day, and 4 in 30 days** (1 to 10). Between 9 am and 9 pm India time. A restaurant can
  choose other hours, but the database refuses anything outside 8 am to 9 pm

| Message | When |
|---|---|
| Birthday | On the day. 29 February is kept on the 28th in other years |
| Thank you | 0 to 72 hours after a visit, and not later than 3 days after that |
| We miss you | After 14 to 365 days without a visit, and not later than 60 days after that |

Who is due is **worked out each time**, never stored. So a stop, a visit or a changed rule counts at once. Consent,
the limit, the hours and the day are checked again, under a lock, when a message is begun.

## How a message goes

1. Staff open one (`POST /messages`). That makes a row, `open`, and it counts as sent from then on
2. The screen shows the text and opens WhatsApp with it. Staff press Send there
3. They say whether it went (`POST /messages/:id/done`). "Not sent" gives the message back. What is decided stays

The row holds no text, name or number. Every message ends with a line we add, with the link to the guest's page.

## The guest's page

`/api/public/<place>/docks/follow-ups/guests/<guest>`, without a sign-in. `<guest>` is 80 random bits. It has the
restaurant's name and no name, number or visit. The guest can say how it was, once a day, and stop messages.

**The review link is shown to everybody alike**, before and after an answer, whatever it is. Showing it only to happy
guests is against Google's rules. Do not change this.

## By itself

`api/sender.ts` has the adapter for WhatsApp's Cloud API and `sendDue`, which sends what is due. Both are tested with
a stand-in and **nothing starts them**. `isConnected` says no, so the rules refuse `automatic`. Before it can run:

- The owner needs a Meta business account, an approved sender and approved templates, and pays for each message
- To build: where a restaurant's account is kept, and the webhook for delivery and for a STOP that is typed as an
  answer. Until then staff switch messages off for whoever answers STOP
- Check the adapter against Meta's documentation of that day. It was written without an account to try it on

## Routes, under `/api/docks/follow-ups`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Staff routes need `customers.phone`
(cashier, manager, owner). Rules, templates, files, feedback and results need `docks.manage`.

| Route | |
|---|---|
| `GET /queue` | Who is due, and what was opened and not decided |
| `POST /messages`, `/messages/skip`, `/messages/:id/done` | Begin, leave out, decide |
| `GET /guests`, `POST /guests`, `/guests/find`, `GET /guests/:id` | |
| `POST /guests/:id/agree`, `/stop`, `/birthday`, `/link` | |
| `POST /visits` | "Here today" |
| `GET /stopped`, `POST /upload` | At most 100 rows at a time, safe to send again |
| `GET /rules`, `/templates`, and `POST` | Each change is a new row |
| `GET /feedback`, `POST /feedback/:id/seen`, `GET /results` | |

## Not here yet

- Sales from guests who came back. Results count visits, not money
- Whether a guest opened a message: WhatsApp tells only the automatic way
- Messages in several languages. A restaurant can write its own words in any of them
- A new address for one guest's page, if somebody else got hold of it

Run the tests with `node tools/dock-matrix-test/run.mjs follow-ups`.
