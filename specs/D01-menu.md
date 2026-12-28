# D01 Menu

> From `docs/PLAN.md` section 5, word for word. Change the plan and this file together.

**Build order:** 1 (see `release.md`). **Also read:** `money.md` if it touches prices or payments, `offline.md` if it saves records.

## Rules

.01 items, categories, photo, veg/non-veg, tax class · .02 combos · .03 variants, add-ons · .04 timed menus · .05 stock-out · .06 Excel/CSV upload with column matching, preview, error fixing · .07 public digital menu · .08 separate dine-in/parcel/delivery prices · .09 sell by weight.
Deleted items are archived. Re-upload shows changes first. Alone: digital menu. Done: 100-item upload without help; offline stock-out syncs.

## Reuse from `tableos-fresh`

`src/shared/menu-rows.ts`, `src/core/csv.ts` and `src/core/xlsx.ts` (upload, column matching, row checks) with their tests. Remove the fixed 0/5/12/18 tax list. Leave out `menu-photo.ts`: it calls a paid AI service and is not in the plan.

## Screens

- Combos: `b4_combos_mobile_390`
- Edit Menu Item: `b4_item_editor_mobile_390`
- Menu Items: `b4_menu_item_list_mobile_390`
- Diner menu: `b4_public_digital_menu_mobile_390`
- Stock-Out: `b4_stock_out_mobile_390`
- Timed Menus: `b4_timed_menus_mobile_390`
- Menu Upload Preview: `b4_upload_preview_with_errors_desktop_1440`
- Variants & Add-ons: `b4_variants_add_ons_mobile_390`
