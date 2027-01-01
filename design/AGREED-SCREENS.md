# Agreed screens, in words

Drawings of 30 December 2026. The pictures are kept outside this public repo, so this file says what is on them. If you cannot see the pictures, build from here. Names and amounts below are made up.

**Look, for all of them:** the font and colours are those of `packages/ui`, which got a new look on 1 January 2027 (T-135). One green for the main action, one main action on a screen. Plain words instead of icons where words are enough. No box inside a box, no row of icon cards, no coloured pills without a meaning, no big spinner. Lines between rows, not a card for each.

## The restaurant's menu look (T-078). Agreed

- **Owner or manager, "Menu look":** on top a live preview (cover photo, logo with name, two dishes). Below it three choices side by side: Plain, Warm, Dark. Then a list: Cover photo (Change, Remove), Logo (Change, Remove), Dish photos (a switch). One "Save" at the bottom.
- **Guest, public menu:** cover photo across the top, logo and name under it, section buttons, then sections with dishes: veg mark, name, description, price on the right. "Prices include tax." at the end when it is so.
- **Guest, QR ordering:** the same head with the table's name; the price stands under the dish and "Add" on the right.
- **Plain** is today's colours. **Warm** is a cream page with dark brown text and a rust-red action. **Dark** is a near-black page with light text. The veg marks keep their colours in all three.

## Billing (T-093). Agreed

Bills is a page of its own in the staff app.

1. **Bills:** "To bill" lists tables and tokens with the number of items and "Make bill". "Today", with a date picker, lists bills: name, number and time, amount. A refund shows as "₹90 refunded", a void has the amount struck out and "Void". At the end "Bill without an order". A table and an order also get "Make bill".
2. **Make a bill:** items, subtotal, CGST, SGST, round off, total. "Discount" and "Service charge" side by side. At the bottom "Make bill for ₹515". No service charge unless staff add it.
3. **Service charge,** a sheet from below: "Did the guest agree?", "A service charge is the guest's choice. Ask first.", the charge and the new total, then "Guest agreed, add it" or "Leave it off". Only if the owner has set a percent.
4. **Discount:** percent or amount, a reason from a list, the discount and the new total. Above the owner's limit: "Above 10% needs a manager.", the manager's name and PIN. Up to the limit no PIN.
5. **The bill:** the restaurant's name, address, GSTIN and FSSAI; "Tax invoice", number, date, table; items; subtotal, discount, "Service charge 5% added with your OK", tax, round off, total. Then "Take service charge off" (one tap, any staff, no PIN), "Split", "Correct", "Refund", "Void".
6. **Split equally:** number of people with minus and plus, each person's share. **By item:** next to each dish the numbers of the people; tap who had it, two taps share it; "Add a person". It stays one bill with one number.
7. **Correct:** "The old bill is voided and a new one with a new number takes its place.", what was wrong, the new total, "Next: manager's PIN". To change dishes, change the order first.
8. **Void:** a red box with number and amount, "The number stays in your records.", reason, manager, PIN. A manager or the owner needs no PIN, only the reason.
9. **Refund:** all or a part, amount, reason, manager, PIN. It records the refund; how the money goes back comes with Payments.
10. **Afterwards:** a void shows who and when; a replaced bill links to the new one; a refund shows what is left; a bill made twice without internet says which one counts.
11. **Bill without an order:** item, price, how many, "Add item", then as in 2.
12. **Without internet:** a yellow line "No internet. New bills are saved on this device and sent later.", "Not sent" on the bill, and "Correct, void and refund need the internet."
13. **Waiter:** sees bills, splits them and takes the charge off. The cashier makes them.
14. **Before the first bill:** "Set your tax first" with "Set tax"; a cashier reads "Ask the owner or a manager".
15. **Settings, Bills and tax:** GSTIN, GST type, tax on typed items, the discount a cashier can give alone, round to the nearest rupee, "Offer a service charge" ("Never added by itself. Staff ask the guest each time.") and its percent. "Changes count for new bills only."
16. **On a computer:** the list on the left, the chosen bill on the right.

## The public site (T-101). Agreed

- **Top:** the mark (a small table: a flat top on one leg with two feet) and the name, then Features, Pricing, Help, Contact, "Log in" and "Sign up".
- **First screen:** the heading "Take only the features your restaurant needs." on the left, two sentences on the right (menu, QR ordering, tables and kitchen; runs in the browser on the phones you already have), "Sign up" and a plain link "See the features".
- **The picture:** a drawn cafe table with two chairs, in black lines with a green top. On it stand three of our own screens: the guest's menu, the kitchen board and the floor, all showing the same order of table 4. Under the table: "A guest orders. They scan the code at table 4.", "The kitchen cooks. T4 is on the board.", "The waiter sees it. T4 turns yellow on the floor." On a phone two screens stand on the table.
- **"What you can take":** set out like a printed menu, with a dotted line from the name to "Ready" or "Being built" and one line of explanation. Three groups: At the table (Menu, QR ordering, Tables), In the kitchen (Kitchen screen, Printing), At the counter (Orders, Billing and GST, Payments, Punch card, Shifts and cash). Say only what is true on that day.
- **"How it starts":** sign up with your email and pick features; we check each restaurant by hand and send a price; nothing is charged before you agree.

## Loading, missing and down pages (T-102). Agreed

One set of line drawings, all of the same cafe table and chairs. Each page says what happened and what to do next.

| Page | Drawing | Words | Action |
|---|---|---|---|
| Not found (site) | Two chairs, the table only as a dotted line | "This table isn't on the floor. There is no page at this address. The link may be old or mistyped." | "Go to the home page", "Help" |
| Server down or being updated (everywhere) | Chairs put up on the table | "Closed for a few minutes. We are working on the server. This page opens by itself when we are back." and "Staff who are already signed in can go on working. Nothing they save is lost." | "Check now" |
| No internet at the first opening | A table lamp, its plug on the floor | "No internet. This phone needs a connection the first time it opens. Check the Wi-Fi or mobile data." | "Try again" |
| Something broke (any app) | A tilting table, a cup sliding | "This screen did not open. Your saved work is safe. Open it again, or go back to Home." and "If it keeps happening, tell us this code:" with a short code | "Open again", "Home" |
| Guest, before scanning | The table with a code stand | "Scan the code on your table. Open your camera and point it at the code. The menu opens here." | none |
| Guest, visit over | The table with an empty plate and a cup | "This visit has ended. To order again, scan the code on your table." | "See the menu" |

"Nothing they save is lost" may only be said where it is true.

**Loading:** under a third of a second nothing is shown. After that the page keeps the shape of what is coming, in grey blocks, so nothing jumps. Words that we already know, such as "Floor" and "Main hall", are real from the start. After 8 seconds one line: "Still loading. The connection is slow. Try again". Opening the app: a white page with the mark and the name, no spinner. **Empty lists:** plain words where the list will be ("No items yet. Upload your menu from Excel, or type the first dish."), with "Upload a file" and "New item".

## Calmer screens inside the apps (T-103). Agreed

The floor, the order pad and the kitchen board stay as they are.

- **Guest, "Your orders":** each order starts with its state in large words with a small sign ("Being made" in green, "Not accepted" in red with the reason), the time, the dishes, "Total, before tax". Heavy lines between orders, no boxes. The order that is being made comes first. "Call waiter" on top, "Add more" at the end.
- **Owner's home:** the restaurant's name, "On trial until 13 January 2027. Your plan", one box "Finish setting up, 0 of 4, Next: add your menu", then two short lists: Guests (Waitlist, Reservations, Table problems, each with its state, such as "No one waiting") and Set up (Public menu, Floor plan). Nothing that the bar below already has. The bar has words only.
- **Admin home:** the heading says what needs doing ("2 restaurants are waiting for a price"), the restaurants with "Set price", then three plain numbers (active restaurants, plans a month, server and backups), then "Ordering in the app is on" with "Turn off for everyone" as a red link, and the legal pages with "Edit".
- "In stock" shows only when something is sold out.

## Restaurants pay us, with Razorpay (T-098 to T-100). Agreed

Agreed as drawn, 30 December, with one setup cost for each restaurant.

- **Owner agrees:** the features without single prices, "Setup, once ₹5,000", "Each month ₹1,198", one tick for features, prices, terms and privacy, "Agree". "Nothing is charged before you agree."
- **How to pay:** "Autopay by card" or "Pay each month yourself" (UPI, card or net banking, with a reminder); autopay by UPI appears once it is switched on. "Today" and "Then" amounts.
- **Approve autopay:** today, the next payment with its date, "Never more than ₹1,600 a month". "A higher price needs your yes first." We never see or keep the card number.
- **Waiting:** "Checking your payment. This can take a minute. Please do not pay again. You can close this page, we will email you." **Paid:** what it was for, the next payment, the card's last four digits.
- **Your plan, Autopay, Payments:** the price, paid until, use another card, turn off autopay ("your plan goes on, you then pay each month yourself"), the list of payments with receipts.
- **A payment failed:** a yellow box with the bank's reason, the dates of the two more tries, the last day, and that paid features then become read-only; "Pay now", "Use another card".
- **A new price above the limit:** now and new, a tick, "Agree and approve card". Until then the old price counts.
- **Admin, features and prices:** for each restaurant its own price for each feature, and a setup cost (0 for none), with "What the owner sees" beside it: only the two sums, never the price of one feature. **Billing:** the month's price, setup, paid until, autopay and its limit, next try, "Record payment", "Give more days", the payments. **Ways to pay** (superadmin): switches for card autopay, UPI autopay and single payments; test mode is shown. **Admin home:** "Payments that need you", only when there are any: failed, paid twice (with "Refund"), autopay turned off at the bank.
- **Setup, before it starts** (admin, Billing): the row "Setup" reads "₹5,000 paid 5 Jan 2027. Not started, so refunded in full if they cancel", with a "Start setup" button.
- **Start setup,** a small window: "We email the owner of Sample Kitchen that setup starts now. From then on the ₹5,000 is refunded only if we cannot finish it." with "Cancel" and "Start setup". The time it started is saved. The live terms say the same, so the build must match them.

## Kitchen slips and the printed bill (T-092). Agreed

- **Every kitchen slip:** "KITCHEN TICKET" on top, the table or parcel in very large letters, KOT number, date and time, staff, station, then the dishes in bold ("2 x Paneer Tikka (Large) + Extra mint chutney") with a note on the line below. No prices.
- **More for the same table:** "\*\*\* ADDED \*\*\*" on top. **Cancelled:** "CANCELLED" very large, the dishes, the reason. **A later course:** the first dishes, then "HOLD COURSE 2" very large, "Do not start yet" and its dishes. When the waiter starts it: "START NOW" very large, "These were on hold".
- **Printed again:** "\*\*\* Copy \*\*\*" on top, on slips and bills. Small paper has the same order of lines, wrapped.
- **A name that the printer cannot write:** "[NAME NOT PRINTED]" with the quantity, and at the end "This printer cannot write some of the names above. Ask the waiter."
- **The bill on paper:** name, address, GSTIN, FSSAI, "TAX INVOICE", number, table, date and time; item, quantity, rate, amount; subtotal, discount, CGST, SGST, round off, "TOTAL" in bold, how it was paid, "Thank you. Please visit again."
- **The waiter, "Tell the kitchen":** each slip that did not reach the kitchen, with the reason in orange ("The printer cannot write this name. Tell the kitchen.", "No slip could be made. Tell the kitchen."), the dishes in their own script, and "Told kitchen".
- **Kitchen stations:** a yellow box when nothing would reach a station: "Tandoor only has printed slips on, and no printer is set up for the kitchen. Nothing reaches it: add a printer, or turn on its screen or voice."
