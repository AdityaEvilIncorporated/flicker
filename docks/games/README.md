# Games (`games`)

Dock number 18. Table prefix `dk_games_`. Scratch cards, visit streaks and bringing a friend. Migrations
1800 to 1819.

**Not for real restaurants yet.** Prize games need a CA or a lawyer first (D-040, `specs/money.md`). Keep it "Coming
soon" in the price list until then. Only the test restaurant has it.

Works alone: staff type the number and the amount of a paid bill. With Billing on, a game belongs to a bill.
With Payments on, that bill has to be paid. It needs the internet: nothing is kept on a device.

## The three games

- **Scratch cards.** One card for each paid bill. The server draws it with `crypto.randomInt` when it is
  given out, from 1,000 numbers, and keeps the number. Scratching only shows the result. Asking again gives the same
  card. Staff are not told what it won until the guest shows it. The guest reads the chances on the card
- **Visit streak.** A visit in each of so many days, weeks (from Monday) or months in a row brings a
  prize, and then it begins again. Only visits since the game began count
- **Bring a friend.** A guest's page has an invitation with a code of its own, which opens nothing of theirs. With the
  friend's first paid bill both get a prize. A friend is new when no bill was noted for them in Games before

## Prizes

- **What a prize costs the restaurant counts towards the budget** when it is won. What nobody collected in
  time, or what was taken back, is free again. A lock for each game keeps the budget when two tills play at once
- A drawn prize that is all won, or does not fit in the budget, wins nothing, and its line on the card says "All
  won". When nothing fits any more, the game stops by itself
- A change to a game counts on. "Start again" is a new `gameId` with a whole budget
- A prize costs at most Rs 10,000, so that nobody at a counter has to deal with tax on winnings
- It is a thing that staff hand over, not money off a bill. Handing over happens once and cannot be undone
- A bill that is void or wholly given back takes its prizes back, unless they were handed over. A correction
  keeps its card. Bills can be played for on their day and the two days after

## Who it belongs to

One member for each customer in the base's list, which has the name and number. Deleting the customer closes their
page. The rows stay, without a person. Of a typed bill number only a hash is kept.

Three pages need no sign-in: `/api/public/<place>/docks/games/cards/<card>`, `/guests/<guest>` and
`/invites/<code>`. Each code is 80 random bits. They show no name, number, bill or id.

When the restaurant stops paying for the feature (read-only), guests still see and collect what they won.

## Routes, under `/api/docks/games`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`. Everything needs `customers.use`
(cashier, manager, owner), and `/games` needs `docks.manage`.

| Route | |
|---|---|
| `GET /ready` | Which games run |
| `GET /games`, `POST /games` | How they are set up and how they go, and new terms |
| `POST /bills/find` | What a bill can bring, and what it brought |
| `POST /cards` | The scratch card of a bill |
| `POST /visits`, `POST /visits/:id/remove` | Whose bill it was, with `invitedBy` for a friend |
| `GET /guests`, `GET /guests/:id`, `POST /guests/:id/link` | Guests, and the address of their page |
| `POST /find` | By the code of a card or a guest, or by customer |
| `POST /wins/:id/give` | The prize is handed over |

## Not here yet

- A prize that takes money off the bill by itself. Give a coupon of Rewards as the prize instead
- A payment that is taken back does not take the card back. Voiding or refunding the bill does
- A friend who came before Games was on, or whose bills were never noted here, counts as new
- A new address for one guest's page, if somebody else got hold of it

Run the tests with `node tools/dock-matrix-test/run.mjs games`.
