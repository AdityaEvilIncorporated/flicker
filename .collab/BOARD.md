# Board

Only the orchestrator edits this file. Each task is one branch and one pull request into `dev`.

**The owner approved all 16 stage 0 tasks on 2026-12-28 (D-007).** Since then screens need no approval first (D-035).

The test restaurant (PR 137) and the repairs from the tries with Razorpay's test keys (PR 140) had no task number. Both are merged.

What is live since 1 January 2027: `v1.7.3` since 2 January, 13:36 IST, with everything up to PR 212.

Later features (T-121 to T-134) each take the hundred of their dock's number, up to 19. Order of the last seven: T-128, T-129, T-131, T-133, T-132, T-134, T-130 last, because it touches prices everywhere.

## Stage 0: the base

A task may start as soon as everything it needs is merged. At most 4 tasks are being built at once, counted across all agents together (D-020). Claim one at a time, and only when you start it.

1. T-002
2. T-003, T-004, T-008
3. T-005
4. T-006, T-009
5. T-007, T-010
6. T-011, T-013, T-014
7. T-012, T-015
8. T-016
9. T-017

T-018 was split off from T-009. It can run any time after T-007, and must be done before D01.
T-019 comes from the sign-in and staff reviews. It can run any time after T-007, and must be done before T-016.
T-020 was split off from T-016 and can start now.
T-032 to T-034 are the staff app's own screens (D-010). T-034 may finish after going live.

**To avoid clashes:** each task uses only its own migration numbers, and adds one line where the server registers routes. If the lockfile clashes, take the one from `dev` and run `pnpm install` again.

| Task | Migration numbers |
|---|---|
| T-004 | 0001 to 0009 |
| T-006 | 0010 to 0019 |
| T-007 | 0020 to 0029 |
| T-009 | 0030 to 0039 |
| T-010 | 0040 to 0049 |
| T-011 | 0050 to 0059 |
| T-013 | 0060 to 0069 |
| T-014 | 0070 to 0079 |
| T-015 | 0080 to 0084 |
| T-024 | 0085 |
| T-098 | 0090 |
| T-099 | 0092, 0093 (control) |
| T-100 | 0094 (control) |
| T-077 | 0083, 0084 and 0099 (control) |
| T-080 to T-083 | 0086 to 0089, one each |
| T-035, T-062 | 0090 to 0094 |
| T-036 | 0095 |
| T-031, T-064 | 0096, 0097 |
| T-016 | 0098 |
| T-112 | 0021 (data) |
| T-119, T-120 | 0100 to 0102 (control), T-120 also 0332 in Billing |
| T-121, T-122, T-123 | 1600 to 1619, 1700 to 1719, 1800 to 1819 |
| T-124, T-125 | 0400 to 0419, 0900 to 0919 |
| T-126, T-127 | 1300 to 1319, 1200 to 1219 |

| Task | What | Needs | Model | State |
|---|---|---|---|---|
| [T-001](tasks/T-001.md) | First setup | | Strongest | Done |
| [T-002](tasks/T-002.md) | Repo skeleton and checks | T-001 | Mid | Done |
| [T-003](tasks/T-003.md) | Money, tax and receipts | T-002 | Strongest | Done |
| [T-004](tasks/T-004.md) | Databases and restaurant separation | T-002 | Strongest | Done |
| [T-005](tasks/T-005.md) | API base with safe errors | T-004 | Strongest | Done |
| [T-006](tasks/T-006.md) | Sign-in | T-005 | Strongest | Done |
| [T-007](tasks/T-007.md) | Staff, PINs, roles and devices | T-006 | Strongest | Done |
| [T-008](tasks/T-008.md) | Shared look and app shells | T-002 | Mid | Done |
| [T-009](tasks/T-009.md) | Dock kit and switches | T-005, T-008 | Strongest | Done |
| [T-010](tasks/T-010.md) | Messages between docks | T-009 | Strongest | Done |
| [T-011](tasks/T-011.md) | Offline storage and sync | T-007, T-010 | Strongest | Done |
| [T-012](tasks/T-012.md) | QR send and scan | T-011 | Strongest | Done |
| [T-013](tasks/T-013.md) | Live updates, settings and health | T-007, T-010 | Strongest | Done |
| [T-014](tasks/T-014.md) | Activity log, backup and export | T-007, T-010 | Strongest | Done |
| [T-015](tasks/T-015.md) | Admin essentials | T-013, T-014 | Strongest | Done |
| [T-016](tasks/T-016.md) | Public site, signup and setup | T-015 | Mid, with strongest review | Done |
| [T-017](tasks/T-017.md) | Stage 0 check | T-012, T-016, T-018 to T-024, T-032, T-033, T-067, T-068 | Strongest | Done (PR 62) |
| [T-018](tasks/T-018.md) | Dock kit follow-ups | T-007, T-009 | Strongest | Done |
| [T-019](tasks/T-019.md) | Sign-in follow-ups | T-007 | Strongest | Done |
| [T-020](tasks/T-020.md) | Public site pages | T-008 | Mid | Done |
| [T-021](tasks/T-021.md) | Get ready to go live, without deploying | | Strongest | Done |
| [T-022](tasks/T-022.md) | Request limits for a busy restaurant | T-013, T-019 | Mid, with strongest review | Done |
| [T-023](tasks/T-023.md) | Launch kit follow-ups | T-021 | Strongest | Done |
| [T-024](tasks/T-024.md) | Site pages the owner can edit | T-015, T-020 | Mid, with strongest review | Done |
| [T-067](tasks/T-067.md) | Deploy check works again | T-021 | Mid, with strongest review | Done |
| [T-068](tasks/T-068.md) | Launch guide and launch scripts fixed | T-021, T-024, T-067 | Strongest | Done (PR 52) |
| [T-032](tasks/T-032.md) | Dock screens in the apps | T-007, T-018 | Mid | Done |
| [T-033](tasks/T-033.md) | Staff sign-in and settings screens | T-019, T-032 | Mid, with strongest review | Done |
| [T-034](tasks/T-034.md) | Offline, backup and alert screens | T-011, T-012, T-013, T-014, T-032 | Mid | Done (PR 65) |

## Going live and features (D-009)

The site goes live as soon as stage 0 is complete (T-017). Features are built alongside it, in the order in `specs/release.md`, starting with D01 Menu. At most 4 build threads run at once, and a stage 0 task always goes first.

- Feature tasks are T-030 to T-059. T-030, contracts between docks, comes first: it lets the five docks be built side by side.
- When threads are short: Menu, QR ordering, Orders, Tables, Kitchen.
- T-031 and T-035 both change the dock kit, so they never run together.
- Base migrations use 0001 to 0099. A dock uses the hundred of its own number: D01 has 0100 to 0199, D02 has 0200 to 0299, and so on to D22.
- No dock starts before T-010 and T-018 are merged.
- Every listed screen is drawn. See `design/INDEX.md` for mistakes not to copy.

| Task | What | Needs | Model | State |
|---|---|---|---|---|
| [T-030](tasks/T-030.md) | Contracts between docks | T-005 | Strongest | Done |
| [T-031](tasks/T-031.md) | Calls between docks | T-010, T-018, T-030 | Strongest | Done |
| [T-035](tasks/T-035.md) | Public codes and diner visits | T-007, T-010 | Strongest | Done |
| [T-036](tasks/T-036.md) | Customer records | T-007, T-010 | Strongest | Done (PR 26, PR 45) |
| [T-037](tasks/T-037.md) | Menu file reading | T-003 | Mid, with strongest review | Done |
| [T-038](tasks/T-038.md) | Menu records and rules | T-031 | Strongest | Done |
| [T-039](tasks/T-039.md) | Menu screens for staff | T-032, T-037, T-038 | Mid | Done (PR 54) |
| [T-040](tasks/T-040.md) | Public menu and WhatsApp order | T-032, T-035, T-038, T-062 | Mid, with strongest review | Done (PR 67) |
| [T-041](tasks/T-041.md) | Menu offline and release check | T-011, T-013, T-039, T-040 | Strongest | Done (PR 93) |
| [T-042](tasks/T-042.md) | QR ordering records and rules | T-031, T-035, T-064 | Strongest | Done (PR 55) |
| [T-043](tasks/T-043.md) | Waiter calls and reminders | T-013, T-042 | Mid, with strongest review | Done (PR 68) |
| [T-044](tasks/T-044.md) | QR ordering screens for diners | T-032, T-042, T-060 | Mid | Done (PR 71, PR 80) |
| [T-045](tasks/T-045.md) | QR ordering screens for staff | T-032, T-042, T-043 | Mid | Done (PR 77) |
| [T-046](tasks/T-046.md) | Staff edits, disputes and offline orders | T-012, T-044, T-066 | Strongest | Done (PR 92) |
| [T-047](tasks/T-047.md) | QR ordering release check | T-041, T-045, T-046 | Strongest | Done (PR 106) |
| [T-048](tasks/T-048.md) | Order records and rules | T-031, T-064 | Strongest | Done |
| [T-049](tasks/T-049.md) | Order pad and counter screens | T-032, T-048 | Mid | Done (PR 61) |
| [T-050](tasks/T-050.md) | Token status, pickup screen and pre-orders | T-013, T-032, T-035, T-036, T-048 | Mid, with strongest review | Done (PR 83) |
| [T-051](tasks/T-051.md) | Orders offline and release check | T-011, T-012, T-049, T-050, T-066, T-069 | Strongest | Done (PR 96) |
| [T-052](tasks/T-052.md) | Table records and rules | T-031, T-064 | Strongest | Done |
| [T-053](tasks/T-053.md) | Floor screens | T-013, T-032, T-052 | Mid | Done (PR 60) |
| [T-054](tasks/T-054.md) | Waitlist, reservations and table issues | T-032, T-036, T-052 | Mid, with strongest review | Done (PR 76) |
| [T-055](tasks/T-055.md) | Tables offline and release check | T-011, T-012, T-053, T-054, T-066, T-069 | Strongest | Done (PR 87) |
| [T-056](tasks/T-056.md) | Kitchen records and rules | T-031, T-064 | Strongest | Done |
| [T-057](tasks/T-057.md) | Kitchen screens | T-013, T-032, T-056 | Mid | Done (PR 63) |
| [T-058](tasks/T-058.md) | Kitchen offline and release check | T-011, T-012, T-057, T-066, T-069 | Strongest | Done (PR 97) |
| [T-059](tasks/T-059.md) | First docks together | T-041, T-047, T-051, T-055, T-058 | Strongest | Done (PR 130) |
| [T-060](tasks/T-060.md) | Live updates on feature screens and diners' phones | T-013, T-031, T-032, T-035 | Strongest | Done (PR 56) |
| [T-061](tasks/T-061.md) | Deleted customers stay deleted after a restore | T-023, T-036 | Strongest | Done (PR 64) |
| [T-062](tasks/T-062.md) | Limits and clean-up for diners' visits | T-022, T-035 | Strongest | Done (PR 59), but see O-8 |
| [T-063](tasks/T-063.md) | Admin follow-ups before the first paying restaurant | T-015, T-031 | Mid, with strongest review | Done (PR 73) |
| [T-064](tasks/T-064.md) | Follow-ups for calls between docks | T-031 | Strongest | Done |
| [T-065](tasks/T-065.md) | Setup while waiting and a practice order | T-016, T-049 | Mid, with strongest review | Done (PR 95) |
| [T-066](tasks/T-066.md) | Calls to other docks from offline records | T-011, T-012, T-064 | Strongest | Done (PR 57) |
| [T-069](tasks/T-069.md) | Screens save and show work while offline | T-011, T-049, T-066 | Strongest | Done (PR 78) |
| [T-070](tasks/T-070.md) | Show when the last backup ran | T-014, T-034 | Mid, with strongest review | Done (PR 82) |
| [T-071](tasks/T-071.md) | Restoring onto the real server, and alarms for backups | T-061, T-068 | Strongest | Done (PR 70) |
| [T-072](tasks/T-072.md) | A kitchen screen that stays readable | T-033, T-057 | Strongest | Done (PR 88) |
| [T-073](tasks/T-073.md) | WhatsApp orders from a table | T-040 | Mid, with strongest review | Done (PR 69, PR 81) |
| [T-074](tasks/T-074.md) | Two-step sign-in must not lose the recovery codes (urgent) | T-006, T-033 | Strongest | Done (PR 75) |
| [T-075](tasks/T-075.md) | Keep logs 180 days, and link the privacy page for diners | T-068 | Strongest | Done (PR 79) |
| [T-076](tasks/T-076.md) | Close an account and delete its data | T-023, T-061, T-063 | Strongest | Open |
| [T-077](tasks/T-077.md) | Unpaid restaurants become read-only by themselves | T-063 | Strongest | Done (PR 101) |
| [T-078](tasks/T-078.md) | The restaurant's own look on its public menu | T-040, T-044, T-045 | Mid | Done (PR 115) |
| [T-079](tasks/T-079.md) | No table codes in the server's logs | T-075 | Strongest | Done (PR 85) |
| [T-080](tasks/T-080.md) | The restaurant's own legal details | T-016, T-063 | Strongest | Done (PR 89) |
| [T-081](tasks/T-081.md) | The owner's agreement page | T-024, T-063, T-080 | Strongest | Done (PR 99) |
| [T-082](tasks/T-082.md) | Asking again when the terms change | T-081 | Strongest | Done (PR 117) |
| [T-083](tasks/T-083.md) | Turning off ordering in the app | T-045, T-050, T-073 | Strongest | Done (PR 98) |
| [T-084](tasks/T-084.md) | Saving the logs after a security incident | T-075, T-079 | Strongest | Done (PR 90) |
| [T-085](tasks/T-085.md) | Words that say the restaurant takes the order | T-044, T-045, T-050 | Mid, with strongest review | Done (PR 94) |
| [T-086](tasks/T-086.md) | Dishes staff add in Orders wait for the guests' yes | T-046, T-051 | Strongest | Done (PR 104, PR 109) |
| [T-087](tasks/T-087.md) | Practice in Tables and QR ordering | T-046, T-051, T-065 | Strongest | Done (PR 124) |
| [T-088](tasks/T-088.md) | Small faults in the setup while waiting | T-041, T-065 | Mid, with strongest review | Done (PR 105) |
| [T-089](tasks/T-089.md) | Punch card records and rules | T-031, T-036, T-061 | Strongest | Done (PR 102) |
| [T-090](tasks/T-090.md) | Bill records and rules | T-031, T-048, T-051 | Strongest | Done (PR 100) |
| [T-091](tasks/T-091.md) | Print jobs and rules | T-031, T-048 | Strongest | Done (PR 103) |
| [T-092](tasks/T-092.md) | Slips from Kitchen and bills from Billing go to the printer | T-090, T-091 | Strongest | Done (PR 113) |
| [T-093](tasks/T-093.md) | Billing screens | T-090 | Mid, with strongest review | Done (PR 108) |
| [T-094](tasks/T-094.md) | Punch card screens | T-089 | Mid, with strongest review | Done (PR 139). Livelier, and started at the table, live in `v1.5.0` (PR 191) |
| [T-095](tasks/T-095.md) | Printing screens | T-091 | Mid, with strongest review | Done (PR 135) |
| [T-096](tasks/T-096.md) | Credit notes, and bills for business guests | T-077, T-090 | Strongest | Done (PR 129) |
| [T-097](tasks/T-097.md) | The site says what is really open | T-021 | Mid, with strongest review | Done (PR 107) |
| [T-098](tasks/T-098.md) | A setup cost in the price | T-077, T-081 | Strongest | Done (PR 112) |
| [T-099](tasks/T-099.md) | Restaurants pay us through Razorpay: the server | T-098 | Strongest | Done (PR 116) |
| [T-100](tasks/T-100.md) | Restaurants pay us through Razorpay: the screens | T-099 | Mid, with strongest review | Done (PR 118) |
| [T-101](tasks/T-101.md) | A look of its own for the site | T-097 | Mid | Done (PR 111) |
| [T-102](tasks/T-102.md) | Loading, missing and down pages | T-078 | Mid, with strongest review | Done (PR 128) |
| [T-103](tasks/T-103.md) | Calmer screens inside the apps | T-077, T-078, T-086 | Mid | Done (PR 143) |
| [T-104](tasks/T-104.md) | Limits and mix-ups with several windows | T-077, T-088 | Strongest | Done (PR 114) |
| [T-105](tasks/T-105.md) | Busy, not broken | T-047 | Mid, with strongest review | Done (PR 141, PR 179) |
| T-106 | A way back on every screen, and a calmer sign-up | T-016, T-065 | Strong | Done (PR 122) |
| [T-109](tasks/T-109.md) | Each role sees and may do only what it needs | T-093 for the bar | Strongest | Done (PR 119) |
| [T-110](tasks/T-110.md) | The table page, without its traps | T-109, T-093 | Strongest | Done (PR 123) |
| [T-111](tasks/T-111.md) | Calling a waiter when tables order by WhatsApp | T-073 | Mid, with strongest review | Done (PR 126) |
| [T-112](tasks/T-112.md) | Setting up several phones in a row | T-019 | Strongest | Done (PR 132) |
| [T-107](tasks/T-107.md) | See a restaurant that fills the disk | T-104 | Mid, with strongest review | Open |
| [T-113](tasks/T-113.md) | No order is billed twice, and no bill is forgotten | T-093 | Strongest | Done (PR 121) |
| [T-114](tasks/T-114.md) | Payment keys reach the server safely | T-100 | Strongest | Done (PR 120) |
| T-116 | A restore no longer stops when a restaurant is approved | T-071 | Strongest | Done (PR 125) |
| [T-117](tasks/T-117.md) | Screens for credit notes and business guests | T-096 | Mid, with strongest review | Done (PR 131) |
| [T-118](tasks/T-118.md) | A served item taken back in the kitchen | T-056, T-051 | Strongest | Done (PR 133) |
| T-119 | Contact and other forms that land in the admin | T-015, T-020 | Strongest | Done (PR 138) |
| T-120 | Before approval a restaurant can only ask; the agreement is filled in while approving | T-081, T-082 | Strongest | Done (PR 144, PR 154) |
| T-121 | D16 Rewards | T-094 | Strongest | Done (PR 148, PR 166) |
| T-122 | D17 Follow-ups | T-121 | Strongest | Done (PR 153). Sending by itself is live in `v1.5.0` (PR 196), and off until the owner's Meta account is set up. Gifts and offers are live in `v1.6.0` (PR 202). Replies and automatic answers are live in `v1.7.0` (PR 204) |
| T-123 | D18 Games | T-121 | Strongest | Done (PR 157) |
| T-124 | D04 Payments by guests | T-093 | Strongest | Done (PR 142, PR 145) |
| T-125 | D09 Shifts and cash | T-093 | Strongest | Done (PR 146) |
| T-126 | D13 Reports | T-125 | Strongest | Done (PR 149, PR 160) |
| T-127 | D12 Staff | T-007 | Strongest | Done (PR 152) |
| [T-128](tasks/T-128.md) | D10 Stock and recipes | T-031, T-048 | Strongest | Done (PR 156, PR 163) |
| [T-129](tasks/T-129.md) | D11 Accounts | T-090, T-096 | Strongest | Done (PR 158, PR 169) |
| [T-130](tasks/T-130.md) | D14 Several outlets | T-038, T-126 for the comparison | Strongest | Done (PR 168) |
| [T-131](tasks/T-131.md) | D19 Delivery | T-048 | Strongest | Done (PR 159) |
| [T-132](tasks/T-132.md) | D20 Bar | T-090 | Strongest | Done (PR 162) |
| [T-133](tasks/T-133.md) | D21 Meal plans | T-036, T-089 | Strongest | Done (PR 164, PR 172) |
| [T-134](tasks/T-134.md) | D22 Catering | T-036 | Strongest | Done (PR 167, PR 171) |
| [T-135](tasks/T-135.md) | The new look | T-103 | Strongest | Done (PR 147, 150, 151, 154, 155, 170, 173). Outlets is looked at once it is merged |
| [T-136](tasks/T-136.md) | Simpler screens for guests and staff | T-135 | Strongest | Done (PR 174) |
| [T-137](tasks/T-137.md) | Keyboard shortcuts for taking orders | T-093, T-135 | Strong | Done (PR 175) |
| [T-138](tasks/T-138.md) | Prices for each restaurant, set at the approval | T-120 | Strongest | Done (PR 182) |
| T-139 | The last check of a restore takes good copies and still refuses damaged ones | T-130 | Strongest | Done (PR 187), live in `v1.3.2`. A real backup passed the full restore |
| T-140 | Guests pay by UPI from the table, straight to the restaurant | T-124 | Strongest | Done (PR 189), live in `v1.4.0`. To be tried with real UPI apps |
| [T-143](tasks/T-143.md) | A till rings for guests on every page | T-135 | Strong | Done (PR 209), live in `v1.7.2` |
| [T-144](tasks/T-144.md) | Only staff say that a payment came | T-140 | Strong | Done (PR 212), live in `v1.7.3` |
