-- The menu (T-038). Nothing a restaurant sold is ever deleted: records get archived_at instead.
-- Links are checked at the end of a transaction, so a whole menu can be saved in any order.

CREATE TABLE dk_menu_categories (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_menu_categories');
GRANT SELECT, INSERT, UPDATE ON dk_menu_categories TO flicker_app;
GRANT SELECT ON dk_menu_categories TO flicker_jobs;

-- The restaurant's own taxes. The rate is part of tax_class, and orders and bills keep a copy of
-- it, so a new rate reaches new orders only.
CREATE TABLE dk_menu_taxes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  tax_class text NOT NULL
    CHECK (tax_class ~ '^(gst_([0-9]|[1-4][0-9]|50)(_incl)?|vat_[1-9][0-9]{0,3}(_incl)?|exempt)$'),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_menu_taxes');
GRANT SELECT, INSERT, UPDATE ON dk_menu_taxes TO flicker_app;
GRANT SELECT ON dk_menu_taxes TO flicker_jobs;

-- Small JPEGs only: they share the server's disk and are in every backup.
CREATE TABLE dk_menu_photos (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 61440),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_menu_photos');
GRANT SELECT, INSERT, DELETE ON dk_menu_photos TO flicker_app;
GRANT SELECT ON dk_menu_photos TO flicker_jobs;

-- Prices are for one piece or one kilogram. No parcel or delivery price: the same as dine-in.
CREATE TABLE dk_menu_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  category_id uuid NOT NULL,
  tax_id uuid NOT NULL,
  photo_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  diet text NOT NULL CHECK (diet IN ('veg', 'egg', 'non_veg')),
  sold_by text NOT NULL CHECK (sold_by IN ('piece', 'weight')),
  -- How it can be sold, such as dine-in and parcel but not delivery.
  channels text[] NOT NULL DEFAULT '{dine_in,parcel,delivery}'
    CHECK (cardinality(channels) > 0 AND channels <@ '{dine_in,parcel,delivery}'),
  -- Null when the item has variants, which have their own prices.
  price_paise integer CHECK (price_paise BETWEEN 0 AND 10000000),
  parcel_paise integer CHECK (parcel_paise BETWEEN 0 AND 10000000),
  delivery_paise integer CHECK (delivery_paise BETWEEN 0 AND 10000000),
  sold_out boolean NOT NULL DEFAULT false,
  -- When the person tapped, and who. The later tap wins, also when it arrives first.
  sold_out_at timestamptz,
  sold_out_by uuid,
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (price_paise IS NOT NULL OR (parcel_paise IS NULL AND delivery_paise IS NULL)),
  FOREIGN KEY (tenant_id, category_id) REFERENCES dk_menu_categories (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, tax_id) REFERENCES dk_menu_taxes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, photo_id) REFERENCES dk_menu_photos (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_items_category ON dk_menu_items (tenant_id, category_id);
CREATE INDEX dk_menu_items_photo ON dk_menu_items (tenant_id, photo_id);
CREATE INDEX dk_menu_items_archived ON dk_menu_items (tenant_id, archived_at DESC, id DESC)
  WHERE archived_at IS NOT NULL;
SELECT app.protect('dk_menu_items');
GRANT SELECT, INSERT, UPDATE ON dk_menu_items TO flicker_app;
GRANT SELECT ON dk_menu_items TO flicker_jobs;

CREATE TABLE dk_menu_variants (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  price_paise integer NOT NULL CHECK (price_paise BETWEEN 0 AND 10000000),
  parcel_paise integer CHECK (parcel_paise BETWEEN 0 AND 10000000),
  delivery_paise integer CHECK (delivery_paise BETWEEN 0 AND 10000000),
  sold_out boolean NOT NULL DEFAULT false,
  sold_out_at timestamptz,
  sold_out_by uuid,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_variants_item ON dk_menu_variants (tenant_id, item_id);
SELECT app.protect('dk_menu_variants');
GRANT SELECT, INSERT, UPDATE ON dk_menu_variants TO flicker_app;
GRANT SELECT ON dk_menu_variants TO flicker_jobs;

-- "Choose one bread" or "Extras": how many must and may be picked from its choices.
CREATE TABLE dk_menu_groups (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  min_count integer NOT NULL,
  max_count integer NOT NULL,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (min_count >= 0 AND max_count BETWEEN 1 AND 50 AND min_count <= max_count),
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_groups_item ON dk_menu_groups (tenant_id, item_id);
SELECT app.protect('dk_menu_groups');
GRANT SELECT, INSERT, UPDATE ON dk_menu_groups TO flicker_app;
GRANT SELECT ON dk_menu_groups TO flicker_jobs;

CREATE TABLE dk_menu_choices (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  price_paise integer NOT NULL CHECK (price_paise BETWEEN 0 AND 10000000),
  sold_out boolean NOT NULL DEFAULT false,
  sold_out_at timestamptz,
  sold_out_by uuid,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES dk_menu_groups (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_choices_group ON dk_menu_choices (tenant_id, group_id);
SELECT app.protect('dk_menu_choices');
GRANT SELECT, INSERT, UPDATE ON dk_menu_choices TO flicker_app;
GRANT SELECT ON dk_menu_choices TO flicker_jobs;

-- What a combo always contains. Replaced as a whole when the combo is edited.
CREATE TABLE dk_menu_combo_parts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  combo_id uuid NOT NULL,
  item_id uuid NOT NULL,
  count integer NOT NULL CHECK (count BETWEEN 1 AND 99),
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, combo_id, item_id),
  CHECK (combo_id <> item_id),
  FOREIGN KEY (tenant_id, combo_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_combo_parts_item ON dk_menu_combo_parts (tenant_id, item_id);
SELECT app.protect('dk_menu_combo_parts');
GRANT SELECT, INSERT, UPDATE, DELETE ON dk_menu_combo_parts TO flicker_app;
GRANT SELECT ON dk_menu_combo_parts TO flicker_jobs;

-- Minutes after midnight in India. When it ends before it starts, it runs past midnight and
-- belongs to the day it started on. Days: 0 is Sunday.
CREATE TABLE dk_menu_timed_menus (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  from_minute integer NOT NULL CHECK (from_minute BETWEEN 0 AND 1439),
  to_minute integer NOT NULL CHECK (to_minute BETWEEN 1 AND 1440),
  days integer[] NOT NULL CHECK (cardinality(days) > 0 AND days <@ '{0,1,2,3,4,5,6}'),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (from_minute <> to_minute)
);
SELECT app.protect('dk_menu_timed_menus');
GRANT SELECT, INSERT, UPDATE ON dk_menu_timed_menus TO flicker_app;
GRANT SELECT ON dk_menu_timed_menus TO flicker_jobs;

-- An item in no timed menu is always on.
CREATE TABLE dk_menu_timed_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  timed_menu_id uuid NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, timed_menu_id, item_id),
  FOREIGN KEY (tenant_id, timed_menu_id) REFERENCES dk_menu_timed_menus (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_menu_timed_items_item ON dk_menu_timed_items (tenant_id, item_id);
SELECT app.protect('dk_menu_timed_items');
GRANT SELECT, INSERT, DELETE ON dk_menu_timed_items TO flicker_app;
GRANT SELECT ON dk_menu_timed_items TO flicker_jobs;

-- Every sold-out mark, also those that lost to a later one. Never changed.
CREATE TABLE dk_menu_sold_out_marks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  -- The item itself, or one of its variants or choices.
  target_id uuid NOT NULL,
  sold_out boolean NOT NULL,
  marked_at timestamptz NOT NULL,
  applied boolean NOT NULL,
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_menu_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_menu_sold_out_marks');
GRANT SELECT, INSERT ON dk_menu_sold_out_marks TO flicker_app;
GRANT SELECT ON dk_menu_sold_out_marks TO flicker_jobs;

-- Each change that was saved, by the id its sender made, so that a repeat has one effect.
CREATE TABLE dk_menu_changes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z_]{1,40}$'),
  request_hash text NOT NULL,
  answer jsonb NOT NULL,
  -- Set under the menu's lock, so the newest one names the state of the menu.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_menu_changes_newest ON dk_menu_changes (tenant_id, created_at DESC);
SELECT app.protect('dk_menu_changes');
GRANT SELECT, INSERT ON dk_menu_changes TO flicker_app;
GRANT SELECT ON dk_menu_changes TO flicker_jobs;
