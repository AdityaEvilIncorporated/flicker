# What docks say to each other

The shapes of every call and event between the first five docks. No server code: T-031 makes the calls work. Five docks are built against this, so a change here needs the lead's agreement.

- One file per dock: `menu`, `orders`, `tables`, `kitchen`, `qr`. Each has `<dock>Calls`, a type for the caller (`MenuCalls`) and `<dock>Events`.
- `common.ts` has order lines, amounts and prices. `call.ts` has the rules every call shares.

## Rules

- **Every answer is `{ ok: true, value }` or `{ ok: false, refusal }`.** Any call can answer `not_available` (the other dock is off) or `not_allowed`. Bad input is a mistake in the calling dock and throws.
- **A caller makes the ids.** Each change has its own `changeId`, and a retry sends the same one. A repeat has one effect. The same id for something else is refused with `id_used`.
- **Prices come from Menu.** Phones send `chosenItem`, which cannot hold a price. The server asks `priceItems` and passes the lines on unchanged.
- **Orders belong to a sitting, not a table.** A party keeps its sitting when it moves, so its orders and calls come along. After a merge, ask with the sitting's id and its `mergedSittingIds`.
- **Answer from your own records.** While answering a call, do not call back the dock that asked.
- **Events hold one id.** Read the record to learn what changed.

## Tests

```ts
import { fakeMenu, sample } from '@flicker/schemas/testing';

const menu = fakeMenu();
await menu.calls.priceItems({ channel: 'dine_in', items, agreed: [] });
menu.setAvailable(false); // as if Menu is off
menu.answerNext('priceItems', { ok: false, refusal: { reason: 'not_allowed' } });
```

There is one for each dock. They check input and answers against the contract, and follow the repeat rule.
