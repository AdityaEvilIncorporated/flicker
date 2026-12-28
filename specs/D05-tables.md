# D05 Tables

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 4 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 floor, sections, QR sheet · .02 status · .03 move, merge · .04 waiter view · .05 waitlist · .06 live table card (served, pending, paid, due) · .07 who's handling (any waiter, any table) · .08 issues · .09 reservations.
Tiles (icon, word and colour): white Free, blue Seated, yellow New order, green Ready, purple Bill due, grey Paid, red Call or issue overdue. "Needs me" filter; fixed positions.
Only a waiter frees a table, after full payment. Only a manager closes it unpaid or complimentary (PIN, reason). A table with no accepted order can be freed. Freeing ends the diners' QR sitting.

## Reuse from `tableos-fresh`

Move and merge in `src/services/tables.ts` as a reference. Status colours, live table card, freeing, waitlist and reservations are new.

## Screens

- Floor Editor: `b6_floor_editor_desktop_1440`
- Floor Offline: `b6_floor_offline_banner_mobile_390`
- Free Table: `b6_free_table_mobile_390`
- Manager Close Table: `b6_manager_close_unpaid_free_meal_mobile_390`
- Merge Tables: `b6_merge_tables_mobile_390`
- Move Table: `b6_move_table_mobile_390`
- Reservations: `b6_reservations_mobile_390`
- Table T4 Card: `b6_table_card_mobile_390`
- Table Issues: `b6_table_issues_mobile_390`
- Waiter Floor Grid: `b6_waiter_grid_with_needs_me_mobile_390`
- Waitlist: `b6_waitlist_mobile_390`
- Floor Grid: `staff_floor_grid_mobile_390`
- Floor & Order Split View: `staff_floor_order_split_view_tablet_1024`

## Where screens and plan differ (follow the plan)

- `b6_manager_close_unpaid` offers "Settled offline" as a reason. A settled bill should be recorded as a payment instead, or the cash will not add up.
