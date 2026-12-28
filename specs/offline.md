# Offline and QR sync

> From `docs/PLAN.md` section 4, word for word. Change the plan and this file together.

Read this for any task that saves records on a device.

Every record gets a unique id on the device. Orders, payments and stock are added as new entries, never overwritten. Money or food conflicts are shown to staff. The server rechecks permissions on arrival. A badge shows what is waiting. Warn before browser data is lost.

| Works offline | Saved, sent later | Needs internet |
|---|---|---|
| Menu view, edit, stock-out | Punch stamps | Signup, subscription, feature requests |
| Orders, tokens, table status on that device | Follow-up messages | Diner QR menu (first load) and live ordering |
| Bills, discounts, splits | Stock, expenses, delivery log | Voids, refunds |
| Cash and manual UPI or card entry | Changes to other devices | Reward redemption (except small owner-set limits), games |
| Shifts, staff check-in | | Multi-outlet compare, first login on a device |

Without internet, separate browsers cannot talk to each other. Staff pass orders by voice, paper or QR, and mark "Told kitchen".

**QR send and scan (in the base):** one "Send by QR" and "Scan" button. Signed, tied to one restaurant, scanning twice changes nothing, receiver previews and accepts, price, cancel and cash changes need a manager PIN, large data uses "2 of 4" codes. Diner QRs are unchecked requests. Test on cheap Android phones in restaurant light.

Used for: diner order to waiter; waiter order to cashier or kitchen; "Ready" and "Paid" back; table move, merge, free; stock-outs; shift, stock, expense and report summaries; punch card id and coupons. Not for signup, approvals, messages, games or multi-outlet.

A saved feature list lasts 14 days offline, with warnings. Test first: go offline, bill, close the browser, reopen, reconnect; nothing lost or doubled.
