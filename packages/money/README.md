# Money

Import `@flicker/money` for amounts, tax, dates and splits, and `@flicker/money/receipt` for printed bills and kitchen slips. Amounts are whole paise. Both work in the browser.

`src/carried/` is the proven code from `tableos-fresh` at commit `737dac8`, in its original style.
- Its tests and golden bills are locked by `src/locked-tests.json`. Never edit them.
- In the code, only type notes were added. Put new behaviour in new files beside it.
- `escpos/transports.ts` (network printing) needs Node and is for the Print Helper.
