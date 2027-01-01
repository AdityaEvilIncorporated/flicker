-- Every restaurant gets its own price while it is approved (T-138, D-047). The list says which
-- features can be asked for. A price in it is only where the approval form starts, and may be missing.
ALTER TABLE price_list
  ALTER COLUMN price_paise DROP NOT NULL,
  ALTER COLUMN floor_paise DROP NOT NULL,
  ADD CONSTRAINT price_list_both_or_none CHECK ((price_paise IS NULL) = (floor_paise IS NULL));

-- A price of 0 stood in for none. It must not start an approval form.
UPDATE price_list SET price_paise = NULL, floor_paise = NULL, updated_at = now()
 WHERE price_paise = 0;

-- These are finished, and a restaurant may ask for them now. The others wait, see
-- `packages/schemas/src/releases.ts`. What somebody set to 'soon' stays.
UPDATE price_list SET release = 'live', updated_at = now()
 WHERE release = 'beta'
   AND dock_id IN ('menu', 'orders', 'billing', 'payments', 'tables', 'kitchen', 'printing', 'qr',
                   'shifts', 'stock', 'accounts', 'staff', 'reports', 'punch-card', 'rewards',
                   'follow-ups', 'delivery');
