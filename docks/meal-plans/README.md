# Meal plans (`meal-plans`)

Dock number 21. Table prefix `dk_meal_plans_`. Regular guests pay for meals ahead and use them one by one. Migrations
2100 to 2119.

**Not for real restaurants yet.** Meals paid ahead are prepaid credit, and a CA looks at that first (D-040,
`specs/money.md`). Keep it "Coming soon" in the price list until then. Only the test restaurant has it.

Works alone. It needs the internet: nothing is kept on a device, so that no meal
can be used twice.

With several outlets, plans and the meals left are the same at all of them. Only somebody who works at all of
them changes what is for sale.

## Rules

- **A plan** has a name, a number of meals, times of day, days and a price. A sold plan keeps the terms it was
  paid with. Staff say that it was paid and how: Flicker takes no money for it. The sum is in no bill and no report
- Cash that comes in for a plan, or goes back at an early end, is told to Payments (`recordCash`), so that Shifts
  counts it in the drawer. Without Payments nobody is told. A cash sale that was a
  mistake, and is given back whole in cash, leaves the drawer where it was counted
- **Meals left are counted, never stored**: the meals paid, less those used and not taken back (`findPasses` in
  `api/store.ts` is the one place that counts). A lock for each guest keeps their changes in turn, and the database lets
  one of two devices through
- A guest has one meal at each time of a day in India, over all their plans. One more needs a manager, for that one
  meal. A manager is asked too, so that a second tap is no second meal
- With several plans, a meal comes from the one that ends first
- **A pause** moves the last day by the days that were paused. A day on which a meal was had is not won back, and a
  pause that ends the same day wins nothing. There is no limit to a pause
- **An early end** has a reason and the sum given back, at most what was paid, and is for good. The proposed sum is the unused
  share of the price. Also a plan whose last day has passed can be ended, to give money back
- `meals.correct` is the right for one more meal, taking a meal back, and an early end: managers and the
  owner, or their PIN for that one record. For an early end the PIN is for that very sum
- **To renew**: 3 days or 3 meals to go, or ended in the last 7 days, and no other plan to go on with. "Remind"
  opens WhatsApp with the words in it, only for guests who agreed to messages. A person presses Send. That it was opened is
  noted, not that it was sent

## Who it belongs to

One row for each customer in the base's list, which has the name and number. No text about a person is kept here:
reasons are fixed choices. Deleting the customer closes their page. Their plans stay, without a person, and can
only be ended.

The guest's page is `/api/public/<place>/docks/meal-plans/guests/<guest>`, without a sign-in. `<guest>` is 80 random
bits. It shows the plans and meals left, and no name, number, price or id. Who has the address can show the code, so staff look at the name.

## Routes, under `/api/docks/meal-plans`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Everything needs `customers.use`
(cashier, manager, owner), and changing what is on offer needs `docks.manage`.

| Route | |
|---|---|
| `GET /plans`, `POST /plans` | What is on offer. The same id again changes it |
| `GET /guests`, `POST /guests`, `POST /guests/find` | Guests, newest first. Find by the scanned `code` or by `customerId` |
| `GET /guests/:id`, `/guests/:id/meals`, `POST /guests/:id/link` | One guest, the meals they used, the address of their page |
| `POST /passes` | A plan that was paid. `pricePaise` is what staff saw |
| `POST /meals`, `POST /meals/:id/take-back` | One meal, and a mistake |
| `POST /passes/:id/pause`, `/resume`, `/end`, `/reminded` | |
| `GET /soon`, `GET /today` | Whom to remind, and how many ate |

When the restaurant stops paying for the feature (read-only), what guests paid for is still served, paused and given
back. Switched off, it only shows. Switching off first names the plans with meals left.

## Not here yet

- A pause that is planned ahead
- A new code for a guest, if somebody else got hold of it
- Tax on money paid ahead, and a receipt: both wait for the CA
