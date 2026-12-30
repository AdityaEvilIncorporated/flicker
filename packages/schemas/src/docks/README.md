# What docks say to each other

The shapes of every call and event between the first five docks. No server code: how to answer and make these calls is in `packages/dock-sdk/README.md`. Five docks are built against this, so a change here needs the lead's agreement.

- One file per dock: `menu`, `orders`, `tables`, `kitchen`, `qr`, and `printing` for later docks to call. Each has `<dock>Calls`, a type for the caller (`MenuCalls`) and `<dock>Events`.
- `common.ts` has order lines, amounts and prices. `call.ts` has the rules every call shares.

## Rules

- **Every answer is `{ ok: true, value }` or `{ ok: false, refusal }`.** Any call can answer `not_available` or `not_allowed`. Bad input is a mistake in the calling dock and throws.
- **A dock that is off still answers lookups**, as in the dock kit, so its unpaid orders are not forgotten. It refuses changes, and lookups made with `readWhenOn` (the menu and the table list). One that is not approved or not there refuses everything.
- **Each call lists its `callers`**: `staff`, `diner` or `event`. An event handler has a restaurant but no person, so no role is checked. If a handler needs an answer and gets `not_available`, it throws, and the event is tried again.
- **A caller makes the ids.** Each change has its own `changeId`, and a retry sends the same one. A repeat has one effect and gets the first answer, also when the dock was switched off since. The same id for something else in that dock is refused with `id_used`. A line id belongs to one order for ever.
- **Prices come from Menu.** Phones send `chosenItem`, which cannot hold a price. The server asks `priceItems` and passes the lines on unchanged. A changed tax class counts as a changed price.
- **Orders belong to a sitting, not a table.** A party keeps its sitting when it moves, so its orders and calls come along. After a merge, ask with the sitting's id and its `mergedSittingIds`.
- **An order is open until it is cancelled, or handed over and paid** (`isOpenOrder`). A draft or waiting order is open too, but a table with nothing else can be freed. Before freeing a table, ask Orders and QR ordering, which keeps accepted orders itself while Orders is off.
- **Lock the sitting first** (`lockSittings` in the dock kit) before you change a sitting or save something on it, then read it.
- **Answer from your own records.** While answering a call, do not call back the dock that asked.
- **Events hold one id.** Read the record to learn what changed.

## Tests

```ts
import { fakeMenu, sample } from '@flicker/schemas/testing';

const menu = fakeMenu();
await menu.calls.priceItems({ channel: 'dine_in', items, agreed: [] });
menu.setSwitch('off');
menu.answerNext('priceItems', { ok: false, refusal: { reason: 'not_allowed' } });
```

There is one for each dock. They check input and answers against the contract, and follow the repeat rule.
