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

- `details` takes ids, codes and numbers. Anything a person typed is refused, so save a name or a note on the record itself.
- Entries cannot be changed or removed, by the app or by the owner of the table. The database sets the time.
- `GET /api/activity` needs the right `reports.view`. Filters: `from`, `to` (days in India), `group`, `staffId`. For the next page, send `next` back as `after`.

**A new table joins the owner's download by itself** (`POST /api/export`, owners only). Columns whose name has `hash`, `secret`, `token`, `password`, `cipher` or `encrypted` in it are left out, so name a column that holds a key that way. To leave out a whole table, add it to `LEFT_OUT` in `../export/build.ts` with the reason.
