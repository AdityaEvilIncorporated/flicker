# Punch card (`punch-card`)

Dock number 15. Table prefix `dk_punch_card_`. Stamps, the reward for a full card and a birthday treat.
The server only: the screens come later, and the dock joins the running API with them.

Works alone: staff type the bill number a stamp is for. With Orders on, a stamp belongs to an order. When
the dock is off, nothing can be given or used, staff can still read cards, and the diner's card is closed.

## Rules

- **The restaurant sets the card**: stamps needed (2 to 50), the reward in words, a smallest spend (off
  by default), how many days a reward is good for, a birthday treat, and on or off. Each change is a new
  row and the newest counts. Off stops stamps and treats; what was earned can still be used
- **One stamp for each bill.** Until the billing dock (D03) has its screens, this stands for the bill, and
  then a real bill takes over:
  - An order at a table: one stamp for that party's whole visit, however many orders it holds. A second
    is refused with `meal_already_stamped`. The smallest spend is checked against the whole meal so far
  - Any other order: one stamp for that order
  - Without Orders: one for each bill number and day in India. With Orders on, a typed number is refused
  - The database makes sure, also when two devices try at once
- Practice, cancelled and unanswered orders give none. Whether an order is paid is up to staff to see
- **How full a card is, is counted and never stored**: stamps, less those taken back, less those a reward
  used up. A full card becomes a reward at once and starts again
- A reward keeps the words and the last day it was earned with, and which stamps filled it. It is used
  once
- **Taking back is a new record** with one of five reasons, and needs `stamps.take_back`: a manager, or
  their PIN for that one stamp or reward. The order can then give its stamp to the right card
  - If the stamp had filled a card, the unused reward goes too and the other stamps are back
  - If that reward was used already, another open reward goes, or else the next stamp makes up for it
  - A reward taken back by hand takes its stamps with it. Taking those back as well changes nothing more
  - A used reward cannot be taken back
- **The birthday** is a day and a month. The treat can be given on the day and in the days after it, once
  a year, also when somebody changes the birthday. 29 February counts as the 28th in other years
  - A treat that was taken back still counts as that year's, so it cannot be given twice by taking it back

## Who it belongs to

One card for each customer in the base's list, which has the name and number. Deleting the customer
empties the birthday and the typed bill numbers, also after a restore, and the card opens for nobody.
Stamps and rewards stay, without a person.

The diner opens it at `/api/public/<place>/docks/punch-card/cards/<card>`, without a sign-in. `<place>` is
the restaurant's own public code, `<card>` 80 random bits. It shows stamps and open rewards, and nothing
about the person: no name, number, birthday or ids, and not which reward is a birthday treat. If the
restaurant replaces its public code, make the links again. The card's own code stays the same.

**Open point for the owner:** how a phone number is checked before a reward is used, because it may cost
money. Until then staff confirm the person (`personConfirmed: true`), and it is kept who did. The column
`confirmed_by` has room for another way.

## Routes, under `/api/docks/punch-card`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Everything needs
`customers.use` (waiter, cashier, manager, owner) unless it says otherwise.

| Route | |
|---|---|
| `GET /rules`, `POST /rules` | Setting them needs `docks.manage` |
| `GET /cards`, `POST /cards` | A card for `customerId`, or for a new `name` and `phone`. `existing: true`: they had one, and it is unchanged |
| `POST /cards/find` | By the scanned `code`, or by `customerId` |
| `GET /cards/:id`, `/cards/:id/stamps`, `/cards/:id/rewards` | The card and its history, in pages |
| `PUT /cards/:id/birthday` | `MM-DD` or null |
| `POST /cards/:id/link` | The two codes for the diner's address |
| `POST /stamps` | `card` is `{ cardId }` or `{ code }`, so one request is enough after a scan. Then `orderId`, or `reference` with `spentPaise`. `earned` names new rewards |
| `POST /cards/:id/birthday-treat` | Gives it as a reward |
| `POST /rewards/:id/use` | Needs the internet |
| `POST /stamps/:id/take-back`, `POST /rewards/:id/take-back` | `reason`, and `approvalId` for who may not do it alone |

## Without internet

A device saves `punch-card.stamp.give` (`offline-bodies.ts`), with the stamp's id as the record's. It
arrives once, also when the route had saved it already. Nothing else can be done without internet.

- A manager can accept: `card_off`, `order_needed`, `spend_needed`, `spend_too_low`
- Nobody can accept: `already_stamped`, `meal_already_stamped`, `practice_order`, `order_cancelled`, `order_not_accepted`,
  `order_missing`, `missing_record`, `card_not_set`, `id_used`. Some can be accepted later, once the
  order has arrived or been taken

## Not here yet

- A party that had paid and been served before it joined another table counts as a meal of its own, so the
  joined party can get one more stamp
- An order that is cancelled after its stamp keeps the stamp until somebody takes it back
- A reward marked as used by mistake cannot be undone
- Events for other docks, such as a follow-up message when a reward was earned (D17)

Run the tests with `node tools/dock-matrix-test/run.mjs punch-card`.
