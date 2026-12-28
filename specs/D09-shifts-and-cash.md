# D09 Shifts and cash

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 13 to 15 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 open/close · .02 petty cash · .03 blind close · .04 event totals · .05 waiter handover.
One drawer per counter. Differences recorded with reason; closed shifts not edited. Warn about unpaid tables, held cash, unsynced devices.

## Reuse from `tableos-fresh`

`src/services/shifts.ts` as a reference. It allows one shift per outlet; here it is one drawer per counter. Blind close and handover are new.

## Screens

- Blind Shift Close: `b9_blind_close_mobile_390`
- Petty Cash: `b9_petty_cash_mobile_390`
- Shift Open: `b9_shift_open_mobile_390`
- Waiter Handover: `b9_waiter_handover_mobile_390`
- Shift Console: `staff_shift_console_desktop_1440`
