# Bar (`bar`)

Dock number 20. Table prefix `dk_bar_`. Alcohol with the state's tax, bottles and pegs, running tabs, the
age check, selling hours and dry days.

Works alone: it makes and takes its own bills. With Tables a tab can have a table's name. When it is off,
tabs, bills and bottles stay readable and nothing is sold.

**Not for real restaurants yet.** A CA and a lawyer have to check the tax and the rules first. Until then it
is "Coming soon" and on in the test restaurant only.

With several outlets each has its own bar: drinks, bottles, hours, dry days, tabs and bills. The owner types
the rules for each. A manager of one outlet sets its drinks and counts its bottles.

## Money

- Alcohol is outside GST, so none of it goes through Billing or Payments. The owner or a manager types the
  state tax of each drink. It is on top of the price or inside it, for the whole bar
- Bills have a series of their own, `BAR/2627/000001`, without gaps, and say "Bill for alcohol" and that
  they are not a GST invoice. The second
  outlet has `BAR2`. After a restore the series is `B-XYZ`, or `B2-XYZ`
- A bill is paid once and in full, by cash, UPI or card, also shared between them
- A bill is never deleted. It can be made void in the month it was made in, with a reason and by a manager or
  with a manager's PIN. Its tab opens again
- No service charge and no discounts

## Selling

- The owner sets the age, the hours and the dry days. Without them nothing is sold. Only the owner can
  change them, so a manager cannot allow a drink outside them
- A dry day is the whole day in India from midnight. It also ends the evening before
- The ages shown for a few states are a hint. Nothing is filled in from them
- A tab opens with its first drinks, after somebody confirmed the age. Who, when and which age is kept.
  Nothing about the guests is
- A tab is not linked to a customer. Its typed name is emptied when it is paid or closed
- Taking a drink off needs a manager or a manager's PIN, and puts it back in the bottle

## Bottles

- Each drink can say what one bottle holds, and each size how much it takes. A size as big as the bottle
  goes out closed; a smaller one comes from the open bottle, and the next is opened when that is empty
- A count is the truth of its moment. Records that arrive late from a device are put before or after it by the
  time they were made
- Who pours does not count: bottles are for the owner and managers
- Put a drink either here or in Stock, not in both

## Without internet

Drinks and counts are saved on the device and count once. They are checked as of when they were made: a drink
poured inside the hours is taken even if it arrives after them. Bills, payments and changes need the server.

## Addresses, under `/api/docks/bar`

| Address | Right | |
|---|---|---|
| `GET /now` | `orders.take` | rules, drinks and open tabs |
| `POST /rounds` | `orders.take` | drinks for a tab; the first ones open it |
| `POST /tabs/:id/name`, `/tabs/:id/close` | `orders.take` | closing only when nothing is on it |
| `POST /lines/:id/remove` | `orders.take` and a yes | `reason`, `approvalId` |
| `POST /tabs/:id/bill` | `bills.issue` | `totalPaise` as on the screen |
| `GET /bills`, `GET /bills/:id` | `bills.issue` | |
| `POST /bills/:id/pay` | `payments.record` | `parts` |
| `POST /bills/:id/void` | `bills.issue` and a yes | `reason`, `approvalId` |
| `GET /month?month=2027-01` | `reports.view` | state tax and ways of paying |
| `POST /drinks/:id`, `/drinks/:id/archive` | `menu.manage` | |
| `GET /bottles`, `GET /bottles/:id`, `POST /bottles`, `POST /counts` | `menu.manage` | |
| `POST /rules`, `/dry-days`, `/dry-days/:id/remove` | `subscription.manage` | owner only |

## For other docks

`bar.money` (`packages/schemas/src/docks/bar.ts`): `isTakingPayments`, `listCash` and `sumDays`. Shifts asks for
the cash, so it is in the drawer where it was taken. Reports, Accounts and the event totals of Shifts do not ask
yet: **bar money is not in them**. "State tax of a month" in Bar bills has it.
