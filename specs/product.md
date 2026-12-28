# Product rules and restaurant setups

> From `docs/PLAN.md` section 1 and 6, word for word. Change the plan and this file together.

## Product rules

- Every feature can be switched and customised per restaurant. Every dock is sold and run alone, needing only the base (B00).
- A dock never imports another dock or reads its tables. Docks talk through the base (capabilities and events). A missing dock hides its buttons or offers a manual option.
- Switching a dock off blocks new writes and keeps past records readable. Open items (pending orders, unused credit) are flagged first.
- Owners sign up and set up by themselves. They request features; AnatomLabs approves. Approved features can be switched on and off by the restaurant at once.
- The first complete build is the goal, released dock by dock.
- Browser only. Nothing has to be installed. Optional: add to home screen, and the TableOS-derived Print Helper.
- No-code setup and admin. A cafe should set up in about 15 minutes, apart from third-party approvals.

## Restaurant setups

A setup is only a preset of docks and switches, changeable later.

| Setup | Flow | Docks |
|---|---|---|
| Table dining | QR, waiter or desk order; pay at end | 01 02 03 04 05 06 08 |
| Cafe self-pickup | Pay at desk, token, status QR | 01 02 03 04 06 |
| Mixed | Tables with QR plus desk parcel | both above |
| Quick stall | Order, pay, call token | 01 02 04 |
| QR with reception | Scan, reception accepts, collect | 01 08 |
| WhatsApp menu | Scan, send order on WhatsApp | 01, D08.16 |
| Follow-up only | Keeps current billing | 15 17 |

Later, on request: bakery, mess or tiffin, fine dining, bar, cloud kitchen, food truck, kiosk, buffet, hotel, drive-in, catering, chain. Multi-vendor food courts are out. Tables need only a printed QR stand, never a screen.
