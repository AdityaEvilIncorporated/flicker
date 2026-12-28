# D02 Orders

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 3 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 counter · .02 tokens · .03 parcel · .04 hold · .05 notes · .06 cancel (reason; manager PIN once accepted) · .07 phone orders · .08 status QR · .09 pickup screen · .10 ready alert · .11 pre-orders with advance · .12 quick-sell · .13 kiosk.
Stages: Draft, Waiting, Accepted, Preparing, Ready, Served/Collected, Cancelled. Offline tokens carry a device letter. Pay-first or pay-later per restaurant (counter default: pay first). Alone: typed items and prices. Done: three items in under 15 seconds, never doubled.

## Reuse from `tableos-fresh`

`src/services/orders.ts` as a reference for sending, cancelling and stations. Do not copy its counter orders: they sit on hidden tables, and here Orders must work without Tables.

## Screens

- Cancel Item with Manager PIN: `b4_cancel_with_manager_pin_mobile_390`
- Cart: `b4_cart_mobile_390`
- Hold Order: `b4_hold_order_mobile_390`
- Open Orders: `b4_open_orders_mobile_390`
- Order Detail: `b4_order_detail_mobile_390`
- Kitchen Notes: `b4_order_notes_mobile_390`
- Order Pad: `b4_order_pad_mobile_390`
- Phone Order: `b4_phone_order_mobile_390`
- Pickup Token Screen: `b4_pickup_token_screen_desktop_1440`
- Pre-Orders: `b4_pre_order_mobile_390`
- Quick Sell: `b4_quick_sell_mobile_390`
- Self-Order Kiosk: `b4_self_order_kiosk_tablet_1024`
- Tokens: `b4_tokens_mobile_390`
- Order Pad: `staff_order_taking_mobile_390`
