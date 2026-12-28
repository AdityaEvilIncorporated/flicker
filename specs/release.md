# Build order and release

> From `docs/PLAN.md` section 8, word for word. Change the plan and this file together.

| Order | Dock |
|---|---|
| 0 | B00 Base, public site, signup, admin essentials |
| 1 | D01 Menu (with D08.16 WhatsApp ordering) |
| 2 | D08 QR ordering |
| 3 | D02 Orders |
| 4 | D05 Tables |
| 5 | D06 Kitchen |
| 6 | D15 Punch card (may run alongside D08) |
| 7–9 | D16 Rewards, D17 Follow-ups, D18 Games |
| 10–12 | D03 Billing, D04 Payments, D07 Printing and Print Helper |
| 13–15 | D09 Shifts, D13 Reports, D12 Staff |
| 16–22 | D10, D11, D14, D19, D20, D21, D22 |

Features that need a later dock wait for it (paying from the QR page arrives with D04). If a pilot will not re-enter orders into its old billing, move Billing and Printing before loyalty.

Stage 0 order: (1) audit `tableos-fresh` and split this plan into specs; (2) repo, checks, CI; (3) port sign-in, tenants, row security, isolation test; (4) dock kit, generator, lint, matrix test, hello dock; (5) offline storage and sync; (6) QR send and scan; (7) live updates, devices, settings, health; (8) admin essentials and signup.

After stage 0, parallel tracks: ordering, loyalty, site and admin.

**Release:** each dock goes live when it passes alone, with others, and with them off. Coming soon → Beta (chosen pilots) → Live; only Live is sold. Test on staging with fake data. Deploy outside meal hours. Database changes must not break the running version. Nightly backups before the first restaurant.

Start early: Meta business verification, payment gateway verification, a pilot cafe.
