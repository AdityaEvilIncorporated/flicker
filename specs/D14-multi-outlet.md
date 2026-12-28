# D14 Multi-outlet (needs another dock)

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 16 to 22 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 shared menu · .02 outlet prices and items · .03 compare · .04 manager sees own outlet only. Shared pushes never silently overwrite a branch price.

## Reuse from `tableos-fresh`

`src/db/migrations/pg/020_multi_outlet.sql` and the override rules as a reference.

## Screens

- Outlet Compare: `b11_outlet_compare_desktop`
- Outlets: `b11_outlets_desktop`
- Shared Menu Publish Preview: `b11_shared_menu_publish_preview_desktop`

**Missing:** Desktop only; the branch manager view on a phone is missing.
