# D08 QR ordering

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 2 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 table QR · .02 self-order · .03 staff accept · .04 call waiter · .05 tracker · .06 themes, diet filters · .07 pay (full, own items, equal share) · .08 shared table · .09 live staff edit · .10 wait time · .11 add more · .12 my order list and consent · .13 room ordering · .14 outdoor spot QR · .15 pause orders · .16 WhatsApp ordering.

- Accept: first order of each sitting (or every order). Approver: any waiter, chosen super waiter(s), or reception/manager station; automatic only after confirmed online payment. Accept, edit or reject with reason. Repeat alert and tell the manager after 2 minutes.
- Call waiter (Water, Order help, Bill, Clean, Other): last handler, after 30 s all waiters, after 2 min also manager. "I've got it" stops other alerts. One open call per reason. A closed browser may not ring; test.
- Shared table: one live cart and bill per sitting; "Sent" shows on all phones; payment holds an amount briefly to avoid double paying.
- Live edit: diner sees changes and confirms. Staff additions stay off the bill and kitchen until the diner accepts, or staff record "Confirmed at table" (labelled and reported). Diner can tap "I didn't order this". History cannot be erased.
- Offline: a loaded page shows a QR for the waiter. A page never loaded cannot open.
- No login; phone number optional.
- WhatsApp ordering: opens a ready message to the cafe; nothing is recorded in Flicker.

## Reuse from `tableos-fresh`

Accept or reject queue in `src/services/qr.ts`: prices are worked out again by the server when staff accept. Shared cart, sittings, calls, live edit and paying are new.

## Screens

- Table Calls: `b6_table_calls_i_ve_got_it_mobile_390`
- Order Accepted & Rejected: `b8_accepted_rejected_mobile_390`
- Add More Items: `b8_add_more_items_mobile_390`
- Call Waiter: `b8_call_waiter_mobile_390`
- Table Bill: `b8_diner_bill_service_charge_mobile_390`
- Diner menu: `b8_diner_menu_mobile_390`
- Table Order List: `b8_diner_order_list_dispute_mobile_390`
- Item Sheet: `b8_item_sheet_mobile_390`
- Staff Edited Your Order: `b8_live_staff_edit_with_ok_mobile_390`
- Live Order Status: `b8_live_status_wait_time_mobile_390`
- Menu Filters: `b8_menu_filters_mobile_390`
- Show QR to Waiter: `b8_offline_qr_for_waiter_mobile_390`
- QR Orders Paused: `b8_orders_paused_mobile_390`
- Choose How to Pay: `b8_pay_full_own_share_mobile_390`
- Payment Failed: `b8_payment_failure_mobile_390`
- Payment Success: `b8_payment_success_mobile_390`
- Room & Outdoor Ordering: `b8_room_outdoor_ordering_mobile_390`
- Shared Table Cart: `b8_shared_table_cart_mobile_390`
- Waiting for Staff: `b8_waiting_for_staff_mobile_390`
- WhatsApp Order: `b8_whatsapp_order_mobile_390`

## Where screens and plan differ (follow the plan)

- `b8_call_waiter` offers Water, Cutlery, Printed bill, Clean table. The plan says Water, Order help, Bill, Clean, Other.
- `b8_waiting_for_staff` offers "Cancel & edit cart". The plan does not say whether a diner can withdraw an order before it is accepted.
