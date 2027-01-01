-- One menu serves all outlets. What is different at one of them is here (T-130): its own price for a
-- dish or a size, a dish it does not sell, and, except at the first outlet, what is sold out there. The
-- marks of the first outlet stay on the dish, as before.
CREATE TABLE dk_menu_outlet_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  outlet_id uuid NOT NULL,
  -- A dish, a size or an add-on. Ids are never used twice, so it need not say which.
  target_id uuid NOT NULL,
  -- All three together are the outlet's own price. Without the first it asks the price of the menu.
  price_paise integer CHECK (price_paise BETWEEN 0 AND 10000000),
  parcel_paise integer CHECK (parcel_paise BETWEEN 0 AND 10000000),
  delivery_paise integer CHECK (delivery_paise BETWEEN 0 AND 10000000),
  left_out boolean NOT NULL DEFAULT false,
  sold_out boolean NOT NULL DEFAULT false,
  sold_out_at timestamptz,
  sold_out_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, outlet_id, target_id),
  CHECK (price_paise IS NOT NULL OR (parcel_paise IS NULL AND delivery_paise IS NULL))
);
SELECT app.protect('dk_menu_outlet_items');
SELECT app.keep_to_outlet('dk_menu_outlet_items');
GRANT SELECT, INSERT, UPDATE ON dk_menu_outlet_items TO flicker_app;
GRANT SELECT ON dk_menu_outlet_items TO flicker_jobs;
