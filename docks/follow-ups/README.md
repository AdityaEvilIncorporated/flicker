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

The row holds no name or number, and no text but what a gift promised. Every message ends with a line we add, with the link to the guest's page.

## Gifts, and offers to many

With Rewards on, a message can bring a gift: percent off, rupees off or a free dish, for 1 to 90 days (`gift.ts`).
Rewards makes a code for that one guest in the transaction that begins the message, and takes it off one bill. A free
dish is its price off the bill: staff add the dish themselves. **A message that did not go ends its code**, so nobody can
open messages to collect codes. While Rewards is off a message goes without its gift.

A manager can also send an **offer** to everybody who agreed, to regulars (3 days or more here in 90) or to those not here
for 45 days. The screen shows the number of messages and the cost first, and the server refuses to go above that number.
Who gets it is settled then (`dk_follow_ups_offer_guests`). From there it is one more kind of message that is due, after
the others, for 7 days: consent, hours and the limits for a guest are checked again for each one. By itself it goes only to
guests who opened the chat, and not beyond what is left of the month's limit. It can be stopped, but what went stays valid.

## The guest's page

`/api/public/<place>/docks/follow-ups/guests/<guest>`, without a sign-in. `<guest>` is 80 random bits. It has the
restaurant's name and no name, number or visit. The guest can say how it was, once a day, and stop messages.

**The review link is shown to everybody alike**, before and after an answer, whatever it is. Showing it only to happy
guests is against Google's rules. Do not change this.

The guest can also add the birthday there, day and month, while none is known. The page says only whether it is missing.

## By itself

One WhatsApp number writes for every restaurant (`apps/api/src/whatsapp`; the owner's steps are in
`docs/WHATSAPP.md`). It is never tried on the real service. Off until the server has a number, a superadmin gives the
restaurant a monthly limit, and a manager switches "Send by itself" on.

- **The guest starts.** A button in the slot `guest.messages` (menu, order status, punch card, QR orders) opens WhatsApp
  with a text that holds the restaurant's code. Pressing Send there is the yes, for that restaurant only. Only these
  guests get messages by themselves. Staff can still write to others who agreed
- **That yes ends** with any stop and with another number. A yes that staff save afterwards is not enough: only a new
  start, from that number (`guests.chat_consent_id`, `standingConsents`)
- **The number is a setting.** Links lead to `/chat/open`, which forwards to the number of that day
- **Isolation.** The number is shared, the data is not. `desk.ts` finds whose a message is among the chats that this
  guest opened, and keeps it only there. The control database holds a keyed hash of the guest, never the number. If two restaurants could be
  meant, nobody gets it and the guest is asked
- **Stop.** The button in a message ends that restaurant and offers to end all. A typed STOP ends all. A start that
  is told late never undoes a stop
- **Never twice.** A message is saved as begun before it leaves. If the server stops in between it counts as lost and is not
  tried again. When WhatsApp refuses for a reason of ours (no money, a text not approved), it waits and goes later
- The words are fixed (`automatic.ts`), as WhatsApp approves them. New words need a new name there

What guests write is in `dk_follow_ups_replies`, one row for each message, emptied after 180 days and when the guest is
deleted. All outlets share it, as they share guests.

**Staff read and answer them** under "Replies on WhatsApp" (`api/chats.ts`, `dk_follow_ups_answers`). An answer goes
only within 24 hours after the guest wrote, while the yes from the guest's own phone stands, so never after a stop and
never to a newer number. At most 20 until the guest writes again. Each counts one against the month's limit, has the
restaurant's name on it, and is saved before it leaves, so the same one is never sent twice. Staff never see the number.

**The assistant answers by itself** what guests often ask, if a manager switched it on (`api/assistant.ts`). No model and
no guessing: it knows the public menu's address, the guest's own page and up to seven questions that the restaurant
typed. A short text that holds all words of one title gets that answer. Anything else gets the list to choose from, once
in 12 hours, and always with "Ask a person". After that, or after an answer of the staff, it is silent for 12 hours and
answers only what is tapped. Never more than 8 an hour. Its answers are in the chat and count against the month's limit.
Every typed message stays new for the staff.

## Routes, under `/api/docks/follow-ups`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Staff routes need `customers.phone`
(cashier, manager, owner). Rules, templates, files, feedback and results need `docks.manage`.

| Route | |
|---|---|
| `GET /assistant`, `POST /assistant` | The automatic answers |
| `GET /chats`, `GET /chats/:customerId` | Who wrote, and one chat, with until when an answer may go |
| `POST /chats/:customerId/seen`, `…/answers` | Somebody read these replies; an answer of the staff |
| `GET /queue` | Who is due, and what was opened and not decided |
| `POST /messages`, `/messages/skip`, `/messages/:id/done` | Begin, leave out, decide |
| `GET /guests`, `POST /guests`, `/guests/find`, `GET /guests/:id` | |
| `POST /guests/:id/agree`, `/stop`, `/birthday`, `/link` | |
| `POST /visits` | "Here today" |
| `GET /stopped`, `POST /upload` | At most 100 rows at a time, safe to send again |
| `GET /rules`, `/templates`, and `POST` | Each change is a new row |
| `GET /chat`, `/chat/open` under `/api/public/<place>` | Whether the button shows, and the way to WhatsApp |
| `GET /offers`, `POST /offers`, `/offers/:id/stop` | The plan with numbers and cost, the last 20, a new one |
| `GET /feedback`, `POST /feedback/:id/seen`, `GET /results` | |

## Not here yet

- Sales from guests who came back. Results count visits, not money
- How many gifts were used. Rewards knows it, and no screen shows it
- Messages in several languages. A restaurant can write its own words in any of them
- A new address for one guest's page, if somebody else got hold of it

Run the tests with `node tools/dock-matrix-test/run.mjs follow-ups`.
