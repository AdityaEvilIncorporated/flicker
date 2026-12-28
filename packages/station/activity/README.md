# Activity log and the owner's download

**Log every action that touches money, staff, devices or a restaurant's data.** Do it inside the transaction that makes the change, so that neither is saved without the other:

```ts
await recordActivity(tx, principal, {
  action: 'bills.void',
  recordId: bill.id,
  approvedBy, // from useApproval
  amountPaise: bill.totalPaise,
  details: { reason: 'wrong_table' },
});
```

- `details` is for ids, fixed codes from your own code, and numbers. Never pass on anything a person typed: an entry can never be removed. A check refuses the common slips, such as `Ramesh` or `9876543210`, but it cannot know that `ramesh` is a name. Save names and notes on the record itself.
- Entries cannot be changed or removed, by the app or by the owner of the table. The database sets the time.
- `GET /api/activity` needs the right `reports.view`. Filters: `from`, `to` (days in India), `group`, `staffId`. For the next page, send `next` back as `after`.

**A new table with restaurant data joins the owner's download by itself** (`POST /api/export`, owners only). A new table in the control database is added in `../export/build.ts`; a test fails until it is there or left out. Columns whose name has `hash`, `secret`, `token`, `password`, `cipher` or `encrypted` in it are left out, so name a column that holds a key that way. To leave out a whole table, add it to `LEFT_OUT` in `../export/build.ts` with the reason.
