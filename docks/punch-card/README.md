# Punch card (`punch-card`)

Dock number 15. Table prefix `dk_punch_card_`. Stamps, the reward for a full card and a birthday treat.

Works alone: staff type the bill number a stamp is for. With Billing on, a stamp belongs to a bill, and with
only Orders on to an order. When
the dock is off, nothing can be given or used, staff can still read cards, and the diner's card is closed.

## Rules

- **The restaurant sets the card**: stamps needed (2 to 50), the reward in words, a smallest spend (off
  by default), how many days a reward is good for, a birthday treat, and on or off. Each change is a new
  row and the newest counts. Off stops stamps and treats; what was earned can still be used
- **One stamp for each bill**, not for each order:
  - With Billing: one for each bill that is not void. A corrected bill stands for the one it replaced, and
    a stamp given for its orders before there was a bill counts too (`meal_already_stamped`). Two bills
    of one meal are two stamps. The smallest spend is checked against what was paid, less refunds
  - With only Orders: one for a party's whole visit at a table, also after it joined another table, and
    one for each other order. An order that has bills already gives the stamp to its bill
  - Without both: one for each typed bill number and day in India. With either on, a typed number is
    refused. After a customer is deleted, a hash of the number still blocks a second stamp
  - The database makes sure, also when two devices try at once
- Practice, cancelled and unanswered orders give none. Whether an order is paid is up to staff to see
- **How full a card is, is counted and never stored**: stamps, less those taken back, less those a reward
  used up. A full card becomes a reward at once and starts again
- A reward keeps the words and the last day it was earned with, and which stamps filled it. It is used
  once
- **Taking back is a new record** with one of five reasons, and needs `stamps.take_back`: a manager, or
  their PIN for that one stamp or reward. The order can then give its stamp to the right card
  - If the reward it filled has ended unused, only that reward goes, with its stamps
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

**How the guest is checked before a reward is used** (decided 31 December 2026): staff confirm at the
counter that the card belongs to the person, by their name or the last digits of their number
(`personConfirmed: true`). It is free, needs no message, and it is kept who did it. The column
`confirmed_by` has room for another way.

## Screens

- `ui/CardsScreen.tsx`: find or scan a card, and `cards/for/bill/<id>` or `cards/for/order/<id>`, which
  stamps as soon as the guest is known. Billing's and Orders' pages lead there through the slots
  `billing.bill` and `orders.order` (`ui/StampLink.tsx`)
- `ui/RulesScreen.tsx`: the card, its look (`theme`) and the birthday treat
- `ui/public/CardScreen.tsx`: the guest's own page in the diner app. It is never kept on the way
- New stamps land one after the other, in about a second. A filled card then turns over and has the reward
  on its back. A tap ends it, and nothing moves for those who ask their phone for less motion. `ui/news.ts`
  decides what is new, from what the phone saw last
- The guest's page looks for news every 5 seconds for the first 3 minutes, so that the stamp lands on
  their phone while they stand at the counter
- The stamp has the restaurant's first letter on the guest's phone, and a tick in the staff app

## Google Wallet

The guest's page has "Add to Google Wallet" when the server has its two settings and the restaurant may use it
(`passes` in `apps/api/src/docks.ts`). Not on an iPhone.

- The pass has the restaurant's name, the card's colours, a picture of the stamps, the rewards that are ready
  and the card's code to scan. Nothing about the person, so no name or number goes to Google
- Google gets a card only after its guest pressed the button. For any other card that changes, it is asked
  whether it has a pass with this id, and the answer 404 ends it. The id is a hash, so it does not open the
  card, and it must stay as it is: a pass is found by it
- `api/wallet/passes.ts` sends a change a moment after it is saved, also for a stamp that came from a device
  without internet, and tries three more times. We store nothing about it. What is lost in a restart comes with
  the card's next change
- Not sent by itself: a new reward or look for everybody, a reward that ended, and a deleted customer. Each
  comes with the card's next change, or when the guest presses the button again
- `api/wallet/picture.ts` draws the stamps, because a pass takes pictures and none of our screens
- Google never deletes a pass. The guest removes it from their phone
- The button's picture is Google's own and must not be changed

To switch it on, the owner opens an issuer account at Google, makes a service account with a key, and puts both
in the vault: `flicker/google-wallet-issuer` (the number) and `flicker/google-wallet-key` (the key's file as
base64, without line breaks). The server's `flicker` command has to know the two names, so
`scripts/release/server.sh setup` comes before `settings`. Until Google grants "publishing access", only people
on our list there can add a pass, and it says "TEST ONLY". So only the test restaurant has the button. After it,
change the condition in `apps/api/src/docks.ts` to everybody.

## Routes, under `/api/docks/punch-card`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Everything needs
`customers.use` (cashier, manager, owner) unless it says otherwise.

| Route | |
|---|---|
| `GET /rules`, `POST /rules` | Setting them needs `docks.manage` |
| `GET /cards`, `POST /cards` | A card for `customerId`, or for a new `name` and `phone`. `existing: true`: they had one, and it is unchanged |
| `POST /cards/find` | By the scanned `code`, or by `customerId` |
| `GET /cards/:id`, `/cards/:id/stamps`, `/cards/:id/rewards` | The card and its history, in pages |
| `PUT /cards/:id/birthday` | `MM-DD` or null |
| `POST /cards/:id/link` | The two codes for the diner's address |
| `POST /stamps` | `card` is `{ cardId }` or `{ code }`, so one request is enough after a scan. Then `billId`, or `orderId`, or `reference` with `spentPaise`. `earned` names new rewards |
| `POST /cards/:id/birthday-treat` | Gives it as a reward |
| `POST /cards/:id/claim` | The reward of a card that is full already, such as after fewer stamps are asked for |
| `POST /rewards/:id/use` | Needs the internet |
| `POST /stamps/:id/take-back`, `POST /rewards/:id/take-back` | `reason`, and `approvalId` for who may not do it alone |

## Without internet

A device saves `punch-card.stamp.give` (`offline-bodies.ts`), with the stamp's id as the record's. It
arrives once, also when the route had saved it already. Nothing else can be done without internet.

- A manager can accept: `card_off`, `order_needed`, `bill_needed`, `spend_needed`, `spend_too_low`
- Nobody can accept: `already_stamped`, `meal_already_stamped`, `practice_order`, `order_cancelled`, `order_not_accepted`,
  `order_missing`, `bill_missing`, `bill_void`, `missing_record`, `card_not_set`, `id_used`. Some can be accepted later, once the
  order has arrived or been taken

## For other docks

`punch-card.stamp.changed` says that a stamp was given or taken back, with its id only. Whoever wants to know
whose it was and when asks `punch-card.readStamp`. Follow-ups takes it as a visit.

## Not here yet

- A bill or an order that is cancelled after its stamp keeps the stamp until somebody takes it back
- A reward marked as used by mistake cannot be undone
- A new address for one guest's card, if somebody else got hold of it

Run the tests with `node tools/dock-matrix-test/run.mjs punch-card`.
