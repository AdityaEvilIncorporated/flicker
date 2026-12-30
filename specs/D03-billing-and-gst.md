# D03 Billing and GST

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 10 to 12 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 bills · .02 tax types and rates · .03 discounts (reason, PIN) · .04 split · .05 voids, refunds · .06 tax-inclusive prices · .07 voluntary service charge (section 3) · .08 business GSTIN · .09 per-person · .10 online bill page and PDF · .11 send by QR, WhatsApp, email · .12 history.
Bill links are hard to guess. Alone: typed items and amounts. Done: golden bill tests pass, splits add up exactly, numbers never repeat.
- Orders marked `practice` (T-065) are left out: they never count in totals, tax, numbers or stock

## Reuse from `tableos-fresh`

`src/core/tax.ts`, `gst.ts`, `money.ts` and the golden bills, unchanged, as a shared package. `src/services/billing.ts` is a reference for voids and refunds. New: service charge, itemised split, per-device bill series, bill page, editable rates.

**Before offering tax-inclusive prices (.06):** the carried receipt prints the tax rows without saying the tax is already in the price, so the figures look as if they do not add up. Add an "included in price" label outside `packages/money/src/carried/`. The golden trading day (`tax-day.json`) also moves over with this dock.

## Screens

- Bill Preview: `b5_bill_preview_mobile_390`
- Discount with PIN: `b5_discount_with_pin_mobile_390`
- Online Bill: `b5_online_bill_page_mobile_390`
- Past Bills: `b5_past_bills_mobile_390`
- Per-Person Bill: `b5_per_person_bill_mobile_390`
- Send Bill: `b5_send_bill_mobile_390`
- Service Charge: `b5_service_charge_staff_only_mobile_390`
- Split Bill: `b5_split_bill_mobile_390`
- Tax Settings: `b5_tax_settings_mobile_390`
- Void & Refund: `b5_void_refund_mobile_390`
