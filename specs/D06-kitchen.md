# D06 Kitchen

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 5 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 tickets · .02 stations · .03 New/Preparing/Ready/Served per item · .04 timers, late alerts · .05 course hold.
Three switches, any mix, per station, at least one on: screen, printed slip, spoken or handwritten (waiter taps "Told kitchen"). Slips marked ADDED, CANCELLED, COPY. Kitchen can mark sold out, change wait time, flag a problem.

## Reuse from `tableos-fresh`

`src/services/kds.ts` (stations, item states) as a reference. Spoken mode, late alerts and course hold are new.

## Screens

- Told Kitchen: `b6_told_kitchen_mobile_390`
- Cancelled Item: `b7_cancelled_item_tablet_1024`
- Completed Tickets: `b7_completed_tickets_tablet_1024`
- Course Hold: `b7_course_hold_tablet_1024`
- Late Ticket Alert: `b7_late_ticket_tablet_1024`
- Kitchen Output Toggles: `b7_screen_slip_spoken_toggles_mobile_390`
- Station Filter: `b7_station_filter_tablet_1024`
- Kitchen Ticket Board: `b7_ticket_board_tablet_1024`
- Kitchen Display (KDS): `staff_kitchen_display_kds_tablet_1024`
