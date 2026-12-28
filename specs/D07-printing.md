# D07 Printing

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 10 to 12 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 bills · .02 kitchen slips · .03 system, USB, Bluetooth; 58/80 mm · .04 reprint · .05 Print Helper.
Print: always, ask, or never; logo and footer. A failed print never blocks a sale; job waits with Retry.
**Print Helper:** small optional Windows program first (reuse existing network printing code). Pair with a short code, auto-find printers, pick Bills and Kitchen, test print; under 5 minutes to set up; local job starts within about 2 seconds. ESC/POS for USB/network thermal, Windows drivers for others, then Bluetooth; Android later. Retry without duplicates, backup printer, regional text as image, auto-update, accepts jobs only from Flicker. Test browser-to-helper permissions early. Unsigned installer will warn. Publish a tested-printer list; do not promise every printer.

## Reuse from `tableos-fresh`

`src/escpos/` (encoder, documents, preview, network sending with clear error texts) with its tests. New: 58 mm, USB, Bluetooth, the Print Helper and pairing.

## Screens

- 58mm & 80mm Receipt Layouts: `b7_58mm_80mm_bill_kot_layouts_desktop_1440`
- Print Helper: `b7_print_helper_download_pairing_desktop_1440`
- Printer Errors & Retry: `b7_printer_errors_retry_mobile_390`
- Printer List: `b7_printer_list_mobile_390`
- Printer Setup: `b7_printer_setup_mobile_390`
- Test Print: `b7_test_print_mobile_390`
