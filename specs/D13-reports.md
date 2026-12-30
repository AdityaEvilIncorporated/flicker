# D13 Reports

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 13 to 15 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 sales · .02 items, busy hours · .03 tax, discounts, voids, refunds · .04 day summary. Show only active docks. Excel/PDF. Offline is marked incomplete.
- Orders marked `practice` (T-065) are left out: they never count in totals, tax, numbers or stock

## Reuse from `tableos-fresh`

`src/services/reports.ts`, `src/core/ranges.ts` and `src/core/pdf.ts` as references.

## Screens

None yet.
