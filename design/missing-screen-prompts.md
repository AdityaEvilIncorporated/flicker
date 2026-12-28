# Missing screen prompts (Google Stitch)

# Prompt 1: Base: owner home, features, security (App, now)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## B00 Owner Home Mobile 390
The first screen an owner sees. Header: Demo Cafe, and a small "Synced" status. One plain line of three figures: Sales today ₹40,000, Bills 100, Open tables 3. Then a "Needs you" list with two rows: "1 table unpaid for 40 min" and "Drawer short by ₹100". Then four plain rows with chevrons: Reports, Staff, Menu, Features. Bottom navigation: Home, Floor, Alerts, Settings.

## B00 Features Mobile 390
The owner switches approved features on or off. Group "On": Menu, Orders, Tables, Kitchen, each with a toggle. Group "Off": Punch card, with a toggle. Group "Waiting for approval": Reports, with a clock icon and the word Waiting. The base row reads "Staff, devices and backup" and "Always on", with no toggle. One outlined button at the end: Ask for a feature. No prices on this screen.

## B00 Switch Off Feature Mobile 390
A bottom sheet over the Features list. Title: Switch off Punch card? Text: "New stamps stop now. Past cards stay readable." Under it, "Still open": 12 rewards not used yet, with a View link. Buttons: Switch off (red outline) and Keep on (teal).

## B00 Security Mobile 390
Four rows. Two-step sign-in for owner: Off, with a Set up link. Lock the screen after: 5 minutes, tap to change. Lock a PIN after wrong tries: 5 tries, tap to change. Signed-in devices: 4, chevron.

## B00 Backup Mobile 390
Status at the top: check icon, "Backed up", 28 Dec, 12:00. Below it: "Next backup 18:00". Then a short list of the last three backups with date, time and Done or Failed (one Failed row says "Retried and done at 06:20"). One button: Download my data.
```

# Prompt 2: Base: two-step sign-in, QR handover, customer (App, now)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## B00 Two-Step Setup Mobile 390
Step 1 of 2. Title: Set up two-step sign-in. Text: "Scan this with an authenticator app." A QR code, a Copy key link under it, a six-box code field, and the button Turn on.

## B00 Recovery Codes Mobile 390
Step 2 of 2. Title: Save your recovery codes. Text: "Each code works once if you lose your phone." Eight codes in two columns, all in the form SAMPLE-01 to SAMPLE-08. Buttons: Download codes and Copy. A checkbox "I have saved these codes", then the button Done.

## B00 Two-Step Sign-in Mobile 390
Shown after the password. Title: Enter your code. Six boxes, a number keypad, the button Sign in, and a quiet link "Use a recovery code".

## B00 Received by QR Mobile 390
Shown after scanning another phone's QR with no internet. Title: Check before adding. From: Dev, Waiter phone. Order for Table T4: 2 × Masala dosa ₹280, 2 × Filter coffee ₹90, total ₹370. A yellow notice: "1 price change needs a manager PIN" with the row "Filter coffee ₹45 to ₹40". Buttons: Accept (teal) and Reject (outline).

## B00 Customer Details Mobile 390
Header: Asha. Rows: Phone (hidden, with Show), Last visit 26 Dec, Visits 14. Section "Messages": a toggle "Agreed to WhatsApp messages", with "Agreed on 2 Nov". Section "Credit due": ₹4,200. At the bottom a quiet red link: Delete this customer's details, with the note "Bills are kept, without the name and phone."
```

# Prompt 3: Admin panel (Web, now)

```text
Add 5 new web screens, light theme, to this project. They are for a restaurant app used by busy staff in India. Each heading gives the width: Desktop is 1440 px, Tablet is 1024 px.

Use this project's design system exactly, and match the existing Activity Log and AnatomLabs Admin Home screens:
- Instrument Sans only. Page #FAFAFA, white cards and tables with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 240 px left sidebar, active item in #CCFBF1. White 64 px top bar with the page title on the left and actions on the right.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Rows and buttons at least 48 px high. Outlined Material Symbols icons. Tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## A03 Restaurants List Desktop 1440
Sidebar item Restaurants is active. Search box, and filters All, Live, Trial, Payment due, Read-only. Table columns: Restaurant, City, Plan total, Status, Last seen. Four rows: Demo Cafe, Sample Kitchen, Test Tiffin House, Example Bakery. Status is an icon and a word. Clicking a row opens it, so there is no action button in the rows.

## A06 Record Payment Desktop 1440
A right-side panel over the Payments page. Title: Record a payment. Fields: Restaurant (Demo Cafe), Amount ₹2,500, Received on 28 Dec 2026, Method UPI, Reference number, Note. Small text: "This is saved in the history and cannot be erased." Button: Save payment.

## A03 View Private Data Desktop 1440
A dialog over a restaurant page. Title: View Demo Cafe's private data? Text: "You can look but not change anything. The visit is saved in the history with your name." Required field: Reason. Buttons: View data and Cancel.

## A10 Member Limits Desktop 1440
Page for one team member, Meera, role Admin. Section "Restaurants": 6 assigned, Change link. Section "Can do" with toggles: Approve signups at set prices (on), Change prices (off), Give trials (on, up to 14 days), Record payments (on, up to ₹5,000). Section "Cannot do": one grey line, "Default prices, team, security, suspending a restaurant (can only recommend it)." Button: Save.

## A10 Admin Two-Step Setup Desktop 1440
One narrow centred column. Title: Set up your authenticator. A QR code, a six-box code field, the button Verify, and the note "You cannot use the admin panel without this." No sidebar.
```

# Prompt 4: Menu, orders and QR ordering for staff (App, next)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D01 Item Prices Mobile 390
Prices for one item, Masala dosa. Three price fields in one list: Dine-in ₹140, Parcel ₹150, Delivery ₹160. A toggle below: Sell by weight (off), with the hint "Price is per kg". Button: Save prices.

## D01 Weigh and Add Mobile 390
Bottom sheet for an item sold by weight. Kaju sweet, ₹900 per kg. A large weight field showing 250 g, quick buttons 100 g, 250 g, 500 g, 1 kg, a number keypad, and the price worked out as ₹225. Button: Add ₹225.

## D02 Token Status Mobile 390
The customer sees this after scanning the QR on their token slip. Large token A-104 and the word Preparing with an icon. Under it a simple four-step line: Accepted, Preparing, Ready, Collected. Then the items: 1 × Veg thali, 1 × Filter coffee, and "Paid ₹255". No buttons and no login.

## D08 New QR Order Mobile 390
A waiter checks an order a table has sent. Header: Table T4, waiting 1 min 20 s. Items: 2 × Masala dosa ₹280, 2 × Filter coffee ₹90. Note from the table: "Less oil". Total ₹370 before tax. Buttons at the bottom: Accept (large, teal), Edit and Reject (outline). One small line: "The manager is told after 2 minutes."

## D08 QR Ordering Settings Mobile 390
Rows: Staff check: First order of each visit (other choice: Every order). Who can accept: Any waiter (other choices: Chosen waiters, Reception). Wait time shown to diners: 15 min. At the top, one clear toggle row: Take QR orders, On. When it is off, the hint says "Diners can still see the menu and call a waiter."
```

# Prompt 5: Punch card, points and messages (App, next)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D15 Join Card Mobile 390
A diner starts a stamp card from the table QR. Demo Cafe, "5 stamps, 1 free filter coffee". Fields: Phone, Birthday (day and month only, optional). A checkbox, not ticked: "Send me offers on WhatsApp". Text: "You can leave or delete your details any time." Button: Get my card.

## D15 Verify Phone Mobile 390
Title: Check your phone number. Text: "Needed once, before you use a reward." Six-box code field, the button Verify, and the link Send again in 30 s.

## D15 My Details Mobile 390
The diner's own details. Rows: Phone (partly hidden), Birthday 14 March, WhatsApp offers toggle. At the bottom, a red outlined button: Delete my card and details, with the note "Your stamps will be lost."

## D16 Points Rules Mobile 390
Earn: 1 point for each ₹10. Value: 1 point is ₹0.50. Points expire: three choices, After 12 months (selected), On a fixed date, Never. Levels: Regular from 0 points, Gold from 1,000 points. A toggle, on: One offer per bill. Note: "Points already earned keep the date the customer was shown." Button: Save rules.

## D17 Message Rules Mobile 390
How to send: two choices, Tap to send (selected) and Automatic (locked, "Needs WhatsApp approval, charged per message"). Most messages to one customer: 4 a month. Quiet hours: 21:00 to 09:00. One grey line: "Only customers who agreed get messages. Anyone who replies STOP is removed at once." Button: Save rules.
```

# Prompt 6: Billing, printing and shift close (App, next)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D03 Customer GSTIN Mobile 390
Bottom sheet over a bill. Title: Bill to a business. Fields: GSTIN, Business name, State. Under the GSTIN field, a check icon and "Format is right". Buttons: Add to bill, and Remove as a quiet link.

## D07 Print Settings Mobile 390
Printing bills: three choices, Always, Ask each time (selected), Never. The same three choices for kitchen slips, with Always selected. Rows: Logo on bills (toggle), Line at the bottom of the bill ("Thank you, visit again"), Backup printer (Counter printer). Button: Print a test bill.

## D09 Before You Close Mobile 390
A checklist shown before closing a shift. Three rows, each with an icon, a word and a link: Table T4 not paid, ₹840 (Open table). Dev still holds ₹1,200 cash (Take handover). 1 device not synced since 14:10 (See device). Buttons: Fix these first (teal) and Close anyway (outline).

## D09 Shift Result Mobile 390
Shown after the drawer is counted. Title: Shift closed. A short sum: Opening cash ₹5,000, Cash sales ₹10,300, Petty cash paid −₹1,140, Expected ₹14,160, Counted ₹14,060. Then the result, larger: Short by ₹100. Field: Reason (required). Buttons: Save and Print. Note: "A closed shift cannot be changed."

## D09 Event Totals Mobile 390
Money for one event. New Year dinner, 31 Dec. Total ₹96,000 from 64 bills. List: UPI ₹60,000, Cash ₹24,000, Card ₹12,000. Button: Download.
```

# Prompt 7: Reports on the phone (App, next)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D13 Day Summary Mobile 390
Date picker showing 28 Dec 2026. A yellow notice: "1 device has not synced since 14:10. These totals are not complete." Main figure: Total billed ₹42,000 from 100 bills. Then a plain list that adds up: Items ₹41,200, Discounts −₹1,200, GST ₹2,000. Then "Paid by": UPI ₹26,500, Cash ₹10,300, Card ₹5,200. One icon button in the header: Share.

## D13 Sales Mobile 390
Period control: Today, 7 days (selected), Month, Custom. Main figure: Sales before tax ₹3,13,000 from 745 bills. One bar chart, seven teal bars with labels: Tue 36,000, Wed 38,500, Thu 35,200, Fri 48,900, Sat 56,400, Sun 58,000, Mon 40,000. Then a list: Dine-in ₹1,90,000, Parcel ₹78,000, Delivery ₹45,000. Buttons: Excel and PDF.

## D13 Items and Busy Hours Mobile 390
Two tabs: Items (selected) and Busy hours. The list is ranked, each row with a name, number sold and amount: Filter coffee 310, ₹13,950. Masala dosa 142, ₹19,880. Veg thali 96, ₹20,160. A sort control: Most sold. Under the list, a link: Items not sold this week (4).

## D13 Busy Hours Mobile 390
The second tab of the same screen. One horizontal bar for each hour from 08:00 to 22:00, longest at 13:00 and 20:00, with the bill count at the end of each bar. One sentence above: "Busiest at 13:00 and 20:00". No heat map.

## D13 Tax and Changes Mobile 390
Month: December 2026. Section Tax: Taxable sales ₹11,20,000, CGST 2.5% ₹28,000, SGST 2.5% ₹28,000. Section Changes to bills, each row opens a list: Discounts 34 bills ₹8,400, Voids 5 bills ₹2,150, Refunds 3 bills ₹1,260, Service charge added with the diner's OK 21 bills ₹4,500, Items confirmed at the table 6. Buttons: Excel and PDF.
```

# Prompt 8: Staff on the phone (App, next)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D12 Check In Mobile 390
A staff member's own phone, after scanning the restaurant's QR. Demo Cafe. "Hello Dev". Large time 09:05. Text: "Your shift starts at 09:00." One large button: Check in. Quiet link: Not Dev? No map and no location text.

## D12 Who Is Here Mobile 390
Today, 11:30. Three groups. Here now (4): Asha since 09:02, Dev since 09:05, Meera since 10:00, Imran since 10:58. Late (1): Joseph, due 11:00. Later today (1): Lata, 17:00. Each row shows the role and an icon with a word. One button in the header: Add entry.

## D12 Add or Fix Entry Mobile 390
A manager corrects attendance. Fields: Staff (Joseph), Date, Checked in 11:00, Checked out (empty). Reason is required, with quick choices: Forgot, Phone problem, Other. Note: "The first entry is kept in the history." Button: Save entry.

## D12 My Shifts Mobile 390
A staff member's week, one row for each day from Mon 28 Dec to Sun 3 Jan: for example Mon 09:00 to 17:00, Tue Off, Wed 13:00 to 22:00. Today's row is marked with a teal border. Below: "Hours this month 164". No pay figures.

## D12 Tips Mobile 390
Tips for 28 Dec: ₹2,400, UPI ₹1,500 and cash ₹900. Split: Equally (selected) or By hours. Six rows: Asha, Dev, Meera, Imran, Joseph and Lata, ₹400 each, each with a checkbox to include them. Button: Save split.
```

# Prompt 9: Staff and reports on a big screen (Web, next)

```text
Add 5 new web screens, light theme, to this project. They are for a restaurant app used by busy staff in India. Each heading gives the width: Desktop is 1440 px, Tablet is 1024 px.

Use this project's design system exactly, and match the existing Activity Log and AnatomLabs Admin Home screens:
- Instrument Sans only. Page #FAFAFA, white cards and tables with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 240 px left sidebar, active item in #CCFBF1. White 64 px top bar with the page title on the left and actions on the right.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Rows and buttons at least 48 px high. Outlined Material Symbols icons. Tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D12 Check-in QR Tablet 1024
A tablet at the staff door, seen from two metres. No sidebar. Demo Cafe, the time 09:04, one very large QR code, "Scan to check in or out", and a thin line that empties with "New code in 18 s". One outlined button at the bottom: Use PIN instead.

## D12 PIN Check-in Tablet 1024
No sidebar. Left: six large staff name tiles, Dev selected. Right: a four-dot PIN field, a large number pad, and the button Check in. Link: Back to QR.

## D12 Roster Desktop 1440
Sidebar item Staff is active. Title: Roster, 28 Dec to 3 Jan, with previous and next week arrows. A table: six staff down the side, Monday to Sunday across, each cell a time like 09:00 to 17:00 or a grey Off. One cell has a red outline and "Overlap". Buttons: Copy last week (outline) and Publish roster (teal).

## D12 Attendance Upload Desktop 1440
Title: Attendance from fingerprint machine. File name attendance-dec.csv, "118 rows ready, 2 need a name". A table: Name in file, Staff member, Date, In, Out, Status. The two rows without a match have a dropdown "Choose staff". Button: Add 118 entries.

## D13 Reports Desktop 1440
Sidebar item Reports is active. Tabs: Sales (selected), Items, Busy hours, Tax and changes, Day summary. Period control: 7 days. Main figure ₹3,13,000 before tax, 745 bills. One bar chart with seven teal bars: Tue 36,000, Wed 38,500, Thu 35,200, Fri 48,900, Sat 56,400, Sun 58,000, Mon 40,000. Under it a table: Day, Sales before tax. Buttons in the header: Excel and PDF. No side cards.
```

# Prompt 10: Stock (App, later)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D10 Stock List Mobile 390
Search box and two filters: All (48) and Low (2). Rows: item, amount left, and an icon with a word. Ghee 3.8 kg Low, Rice 17.5 kg OK, Milk 12 L OK, Coffee powder 8 kg OK. A plus button in the header opens a small menu: Purchase, Count, Wastage.

## D10 Add Purchase Mobile 390
Fields: Supplier (Sample Traders), Date, Bill number. Items: Rice 25 kg ₹1,500, Milk 40 L ₹2,400, Ghee 5 kg ₹3,000, and an Add item row. Total ₹6,900. Row: Add photo of bill. Paid by: UPI. Button: Save purchase.

## D10 Count Stock Mobile 390
A counting list for one person walking round the store. Each row: item, a large number field, the unit. Under each filled field, the difference: Rice expected 18, counted 17.5, −0.5 kg. Milk expected 12, counted 12, no difference. Ghee expected 4, counted 3.8, −0.2 kg. Progress text: "3 of 48 counted". Button: Save count.

## D10 Wastage Mobile 390
Item: Milk. Amount: 2 L. Reason, four choices: Spoiled (selected), Spilled, Over-cooked, Other. Cost worked out: about ₹120. Button: Save wastage. Below, today's earlier entries as a short list.

## D10 Recipe Mobile 390
Masala dosa. "Used from stock each time one is sold": Dosa batter 150 g, Potato 100 g, Ghee 10 g, and an Add ingredient row. Estimated ingredient cost ₹19, selling price ₹140. Note: "Low stock never stops a sale." Button: Save recipe.
```

# Prompt 11: Accounts (App, later)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D11 Expenses Mobile 390
December 2026, total ₹4,48,000. Rows with name, date and amount: Electricity ₹38,000, Repairs ₹16,000, Rent ₹1,20,000, Petty cash ₹14,000 with the small text "Added from Shifts". A paperclip icon where a photo is attached. Button in the header: Add.

## D11 Add Expense Mobile 390
Fields: Amount (large), What for (a dropdown: Rent, Salaries, Electricity, Repairs, Other), Date, Paid by (UPI, Cash, Bank), Note. A row to take or choose a photo of the bill, with one small preview. Button: Save expense.

## D11 Profit and Loss Mobile 390
December 2026. The label Estimated sits next to the title. One sum from top to bottom: Sales before tax ₹11,20,000, Stock bought −₹3,92,000, then Expenses −₹4,48,000 which opens to Salaries ₹2,60,000, Rent ₹1,20,000, Electricity ₹38,000, Repairs ₹16,000, Petty cash ₹14,000. Result, larger: Estimated profit ₹2,80,000. Note: "Check with your accountant." Button: Download.

## D11 Credit Customers Mobile 390
Customers who pay later. Total due ₹17,700. Rows: Sample Office ₹12,000 of ₹20,000 limit, Asha ₹4,200 of ₹5,000 limit with a yellow Near limit label, Dev ₹1,500 of ₹10,000 limit. A thin bar in each row shows how much of the limit is used. Button in the header: Add.

## D11 Credit Account Mobile 390
Sample Office. Due ₹12,000, limit ₹20,000 with an Edit link. History: 3 Dec Bill ₹8,000, 12 Dec Paid −₹6,000, 20 Dec Bill ₹10,000. Buttons: Record payment (teal) and Send reminder (outline).
```

# Prompt 12: Exports, uploads and outlets on a big screen (Web, later)

```text
Add 5 new web screens, light theme, to this project. They are for a restaurant app used by busy staff in India. Each heading gives the width: Desktop is 1440 px, Tablet is 1024 px.

Use this project's design system exactly, and match the existing Activity Log and AnatomLabs Admin Home screens:
- Instrument Sans only. Page #FAFAFA, white cards and tables with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 240 px left sidebar, active item in #CCFBF1. White 64 px top bar with the page title on the left and actions on the right.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Rows and buttons at least 48 px high. Outlined Material Symbols icons. Tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D11 Tax and Tally Export Desktop 1440
Month: November 2026. Summary line: 2,480 bills, taxable ₹10,50,000, CGST ₹26,250, SGST ₹26,250. A section "Fix before you download": 3 bills have a wrong customer GSTIN, shown as a small table with a Fix link in each row. Two buttons: Download GSTR-1 file and Download Tally file. Note: "This app does not file your return. Send the file to your accountant."

## D10 Stock Upload Desktop 1440
Title: Upload stock list. File stock.xlsx, "46 items ready, 2 need fixing". A table: Item, Unit, In stock, Low level, Status. The two problem rows come first, with the field to correct shown in place: a missing unit, and an amount that is not a number. Button: Add 46 items.

## D01 Menu Upload Changes Desktop 1440
Shown when a menu file is uploaded again. Title: Check what will change. Three filters: New (4), Price changed (6), Not in file (2). The Price changed table: Item, Old price, New price, and a checkbox to apply. Masala dosa ₹140 to ₹150, Veg thali ₹210 to ₹220, Filter coffee ₹45 to ₹50. Note on the last filter: "Items not in the file are archived, not deleted." Button: Apply changes.

## D14 Outlet Prices Desktop 1440
A table of menu items with one price column for each outlet: Main (shared price), Outlet 2, Outlet 3. A price that differs from the shared one is in bold with the word Own. A dash means the outlet does not sell the item. Clicking a price edits it in place. Note: "Sending the shared menu never changes an Own price."

## D17 Follow-up Results Desktop 1440
Period: December 2026. One table: Message, Sent, Came back, Sales from them, Stopped messages. Rows: Thank you 420, 96, ₹48,000, 3. We miss you 180, 27, ₹14,850, 5. Birthday 32, 14, ₹9,800, 0. Note: "Came back means a later bill from the same customer." No charts.
```

# Prompt 13: Outlet manager, delivery and bar (App, later)

```text
Add 5 new phone screens, 390 px wide, light theme, to this project. They are for a restaurant app used by busy staff in India on cheap Android phones.

Use this project's design system exactly, and match the existing Petty Cash, Staff & roles and Settings screens:
- Instrument Sans only. Page #FAFAFA, white cards with a 1 px #D1D5DB border and 12 px corners. No shadows.
- White 64 px top bar with a back arrow and title. 16 px side margins. Buttons and rows at least 48 px high, 10 px corners.
- Teal #0F766E for the one main action. Amber #B45309 for warnings, red #DC2626 for problems. Always an icon and a word, never colour alone.
- Outlined Material Symbols icons. Numbers in tabular figures, money as ₹1,24,500, 24-hour time.

Keep it minimal. One job per screen, one main button, short plain words in sentence case. Leave empty space empty. No gradients, glow, illustrations, emoji, sparkle icons, slogans, decorative charts or extra cards. Do not add anything I have not listed.

Sample data only: use the names and figures below as written. Do not add real restaurants, brands or phone numbers. Make a separate screen for each heading and use the heading as the screen name.

## D14 Outlet Manager Home Mobile 390
A manager who sees one outlet only. Header: Demo Cafe, Outlet 2, with no outlet switcher. Sales today ₹18,400 from 46 bills. "Needs you" rows: "Shared menu sent 4 changes" and "1 price kept as your own". Rows with chevrons: Menu and prices, Staff, Reports.

## D19 Dispatch Mobile 390
Tabs with counts: To pack (2), Ready (1), On the way (3). Card for order D-409: 2 km away, cash to collect ₹640, and three items with checkboxes to tick while packing. Choose rider: Imran. Button: Send out, disabled until every item is ticked.

## D19 Payout Matching Mobile 390
Delivery app: App A. Period: this week. Sum: Order value ₹2,050, App charges −₹471, Should receive ₹1,579, Received ₹1,079. Result, in red with an icon: Short by ₹500. The orders under it: A-8802 Matched, A-8845 Short ₹500. Button: Upload payout file.

## D20 Bar Rules Mobile 390
State: Karnataka, as an example. Selling hours: 10:00 to 23:00. Dry days: a list with dates and an Add date row. Age limit: 21. Tax on alcohol: a percentage field with the note "Alcohol is taxed by the state, not GST. Ask your accountant for the rate." Button: Save rules.

## D20 Food and Bar Bill Mobile 390
One bill in two parts. Food: Paneer tikka ₹300, Fries ₹200, CGST ₹12.50, SGST ₹12.50, food total ₹525. Bar: 2 × Beer ₹600, State tax 10% ₹60, bar total ₹660. Grand total ₹1,185. Buttons: Take payment (teal) and Print (outline).
```

# Fix prompt

```text
Fix the screens you just made, and change nothing else. Match the existing Petty Cash and Activity Log screens: Instrument Sans, white cards with a 1 px #D1D5DB border, no shadows, teal #0F766E on one main button only. Remove any gradient, illustration, emoji, sparkle icon, slogan, extra card or text I did not ask for. Put back any figure you changed.
```
