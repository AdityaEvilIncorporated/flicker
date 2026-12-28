# D04 Payments

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 10 to 12 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 cash and change · .02 card record · .03 UPI QR · .04 split · .05 gateway auto-confirm · .06 diner pays at table · .07 waiter collects.
Money goes to the restaurant's own account. Unpaid, Part paid, Paid; only confirmed online payments count. Reversal needs manager PIN. Overpayment flagged.

## Reuse from `tableos-fresh`

Payment and refund rules in `src/services/billing.ts` as a reference. Gateway, diner payment and UPI confirmation are new.

## Screens

- Card Payment: `b5_card_payment_mobile_390`
- Cash Payment: `b5_cash_with_change_mobile_390`
- Collections by Staff: `b5_collections_by_staff_mobile_390`
- Payment Gateway Setup: `b5_gateway_setup_mobile_390`
- Payment Failed: `b5_payment_failed_mobile_390`
- Payment History: `b5_payment_history_desktop_1440`
- Payment Overpaid: `b5_payment_overpaid_mobile_390`
- Payment Pending: `b5_payment_pending_mobile_390`
- Split Payment: `b5_split_payment_mobile_390`
- UPI QR Payment: `b5_upi_qr_payment_mobile_390`
- UPI QR Billing: `staff_upi_qr_billing_mobile_390`
