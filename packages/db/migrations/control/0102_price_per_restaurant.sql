-- Every restaurant gets its own price while it is approved (T-138, D-047). The list says which
-- features can be asked for. A price in it is only where the approval form starts, and may be missing.
ALTER TABLE price_list
  ALTER COLUMN price_paise DROP NOT NULL,
  ALTER COLUMN floor_paise DROP NOT NULL,
  ADD CONSTRAINT price_list_both_or_none CHECK ((price_paise IS NULL) = (floor_paise IS NULL));
