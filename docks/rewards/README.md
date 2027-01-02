# Rewards (`rewards`)

Dock number 16. Table prefix `dk_rewards_`. Points and levels, offers that apply by themselves, coupons and
happy hours, and credit that a guest paid ahead. Migrations 1600 to 1619.

Works alone: staff type the number and the amount of a bill, and see what to take off. With Billing on, an
offer goes on the bill itself and points belong to a bill. With Payments on, points come when the bill is
paid, otherwise when it is noted. When the dock is off, nothing is earned or used, staff can still read,
and the guest's page is closed.

## Offers

- **One offer for each bill**, or points, not both. On the bill it is the bill's discount, before tax, so
  Billing works out the tax as ever. Staff choose it. Nothing comes off by itself
- Three kinds: `automatic` (shown on each bill that it fits, or once after every so many visits), `coupon`
  (a code) and `happy_hour`. A percentage can have a highest amount. All can have a smallest bill and
  days; a coupon also a limit in all and for each guest
- **Happy hour** goes by when the orders on the bill were begun, all of them. Without orders, by the
  moment it is chosen. Hours and days are India's
- A coupon is never listed at the counter or for guests, and its id is not enough to use it. Only
  managers and the owner see codes. A code is kept in capitals without spaces
- A change adds a new set of terms. The kind and the code stay
- An offer needs no manager's PIN: the owner allowed it when they set it up

### How it gets on a bill

1. `ui/BillOffer.tsx` in the slot `billing.offers` shows what fits (`POST /choices`) and saves the choice
   (`POST /picks`). It hands Billing a `pickedOffer` (`packages/schemas/src/docks/rewards.ts`): an opaque id,
   a name and the discount, nothing about the guest
2. Billing sends `offer: { pickId }` with the bill and calls `rewards.useOffer` in the transaction that saves
   it. Rewards checks everything again, so a made-up discount is refused, and a limit holds when two tills
   take the last one together. If the bill is not saved, nothing is used
3. A choice counts for two hours, and for exactly the sum and the orders it was made for
4. A bill that is void, corrected or fully refunded gives the offer and the points back. A correction can
   use them again at once. After a refund of a part they stay used

It needs the internet: a device never saves a bill with an offer by itself.

## Gifts

Another dock can give one guest a gift (`giveGift`): a percentage or an amount, a last day, and a code of six letters
and digits that works once. Follow-ups puts it in a message, in the same transaction.

- It is its guest's only. Staff type the code under "Coupon code", or choose the guest and see the gift there. The bill
  then counts as that guest's visit
- It goes on a bill the way an offer does: a pick, then `useOffer`, where it is checked again under a lock. A bill
  that is cancelled gives it back
- `endGift` ends one that the guest was never told about. Gifts are not in the list of offers

## Points

- **Rules**: one point for each so many rupees, what a point is worth, when points end (months, the same day
  each year, or never), the fewest to use, the most of a bill they can pay, and up to three levels
- **Points keep the last day they were given**, whatever the rules say later. Used points go back to where
  they came from, with that day
- Whole points only, for what the guest paid with tax, less refunds
- **Levels** go by what bills brought in the last year. A higher one brings more points for each bill
- **Refunds take points back**: first those of that bill, then others. If the guest used them already, they
  owe them, and the next points make up for it. What is owed shows as points below zero
- Nothing is ever stored as a total. `lots` are points that end together, and `moves` add or take
- A corrected bill keeps its guest. All bills in a row of corrections are one visit (`group_id`, the first
  bill of the row)
- Removing a bill from a guest needs `stamps.take_back`: a manager, or their PIN for that visit. If an offer
  is on the bill, correct the bill instead

## Prepaid credit

- **Only the test restaurant can sell it.** A CA or a lawyer has to look at it first (`specs/money.md`).
  `mayHaveCredit` in `apps/api/src/docks.ts` decides, and elsewhere nothing of it shows
- What was sold can always be used, paid out and undone, also when the dock is read-only
- What a guest has is the sum of `credit`, never below zero, and at most Rs 20,000
- **On a bill it is no payment**: the money came when it was sold. Payments puts it on the bill with
  `putOnAccount`, so the bill is settled and no sum counts the money twice
- Cash that comes in or goes out for credit is told to Payments (`recordCash`), so that Shifts counts it in the
  drawer. Without Payments nobody is told. What is undone leaves the drawer where it was counted, also when
  somebody undoes it at another device
- A bill that is void, refunded or corrected to less gives its credit back to the credit first, never as money
- Paying out and undoing need `payments.reverse`: a manager, or their PIN for that entry
- Without Payments no bill knows what is open, so staff type how much is used
- Never without internet. Somebody who was deleted can still be paid out
- Turning the dock off names the guests who still have credit, without their names

## Who it belongs to

One member for each customer in the base's list, which has the name and number. They join with the first bill
or points. Deleting the customer closes their page, and no more can be noted for them. The rows stay, without
a person. Of a typed bill number only a hash is kept.

The guest opens `/api/public/<place>/docks/rewards/guests/<guest>` without a sign-in. `<guest>` is 80 random
bits. It shows points, level and open offers: no name, number, bills, ids or coupons.

## Routes, under `/api/docks/rewards`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Everything needs `customers.use`
(cashier, manager, owner). Setting points, and seeing or setting offers, needs `docks.manage`.

| Route | |
|---|---|
| `GET /ready` | Whether there is anything to use or to note |
| `GET /points`, `POST /points` | The rules |
| `GET /offers`, `POST /offers/:id` | All offers, and a new one or new terms |
| `GET /guests`, `POST /guests/find`, `GET /guests/:id`, `/guests/:id/visits` | By the scanned `code` or `customerId` |
| `POST /guests/:id/link` | The two codes for the guest's address |
| `POST /choices`, `POST /picks` | What fits a bill, and the one that was chosen |
| `GET /bills/:id` | Who is noted on a bill, and what it brought |
| `POST /credit` | A guest pays ahead |
| `GET /guests/:id/credit`, `POST /guests/:id/credit/use`, `/guests/:id/credit/pay-out` | What came and went, paying with it, and money back |
| `POST /credit/:id/undo` | A mistake |
| `POST /visits`, `POST /visits/:id/remove` | `billId`, or without Billing `reference` with `subtotalPaise` |

## For other docks

`rewards.visit.changed` says that a visit was noted or removed, with its id only. Whoever wants to know whose it
was and when asks `rewards.readVisit`. Follow-ups takes it as a visit.

## Not here yet

- Credit cannot have an end, or a bonus on top such as 1,100 for 1,000
- Two docks can settle parts of one bill, Accounts and this one. If the bill then becomes less, whoever hears
  of it first takes off its part first
- More than one offer on a bill
- Points stay when the payment that brought them is taken back, until the bill is voided or refunded
- The activity log has the discount of a bill, but not that it was paid with a guest's points
- Without Billing, an offer for nobody in particular is not counted towards its limit
- A new address for one guest's page, if somebody else got hold of it

Run the tests with `node tools/dock-matrix-test/run.mjs rewards`.
