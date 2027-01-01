-- Stock (T-128): what there is, and every movement that made it so. Movements are only ever added.
-- Amounts are thousandths of a gram, a millilitre or a piece.

CREATE FUNCTION dk_stock_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Stock records cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TABLE dk_stock_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  unit text NOT NULL CHECK (unit IN ('kg', 'g', 'l', 'ml', 'piece')),
  -- At this much or less it runs low. Null: nobody is told.
  low bigint CHECK (low BETWEEN 0 AND 1000000000000),
  -- The sum of its movements, kept by the trigger below so that a list need not add up years.
  amount bigint NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_stock_items_name ON dk_stock_items (tenant_id, lower(name))
  WHERE archived_at IS NULL;
SELECT app.protect('dk_stock_items');
GRANT SELECT, INSERT, UPDATE (name, unit, low, amount, archived_at) ON dk_stock_items TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_stock_items
  FOR EACH STATEMENT EXECUTE FUNCTION dk_stock_no_change();

-- What was bought. A wrong one is taken back with a reason and stays.
CREATE TABLE dk_stock_purchases (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  supplier text NOT NULL CHECK (length(btrim(supplier)) BETWEEN 1 AND 80),
  bill_number text CHECK (length(btrim(bill_number)) BETWEEN 1 AND 40),
  -- The day in India on the bill.
  day date NOT NULL,
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  by_staff_id uuid,
  -- When it came in, as far as counts are concerned: an earlier day counts as the end of that day.
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  taken_back_at timestamptz,
  taken_back_by uuid,
  taken_back_reason text CHECK (length(btrim(taken_back_reason)) BETWEEN 1 AND 120),
  PRIMARY KEY (tenant_id, id),
  CHECK ((taken_back_at IS NULL) = (taken_back_reason IS NULL))
);
CREATE INDEX dk_stock_purchases_day ON dk_stock_purchases (tenant_id, day DESC, id);
SELECT app.protect('dk_stock_purchases');
GRANT SELECT, INSERT, UPDATE (taken_back_at, taken_back_by, taken_back_reason)
  ON dk_stock_purchases TO flicker_app;

CREATE FUNCTION dk_stock_only_taken_back() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.taken_back_at IS NOT NULL OR NEW.taken_back_at IS NULL THEN
    RAISE EXCEPTION 'A purchase can only be taken back, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_taken_back BEFORE UPDATE ON dk_stock_purchases
  FOR EACH ROW EXECUTE FUNCTION dk_stock_only_taken_back();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_stock_purchases
  FOR EACH STATEMENT EXECUTE FUNCTION dk_stock_no_change();

CREATE TABLE dk_stock_purchase_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  purchase_id uuid NOT NULL,
  position integer NOT NULL,
  item_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 1000000000000),
  -- For all of it.
  price_paise bigint NOT NULL CHECK (price_paise >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES dk_stock_purchases (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_stock_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_stock_purchase_lines_purchase ON dk_stock_purchase_lines (tenant_id, purchase_id);
CREATE INDEX dk_stock_purchase_lines_item ON dk_stock_purchase_lines (tenant_id, item_id);
SELECT app.protect('dk_stock_purchase_lines');
GRANT SELECT, INSERT ON dk_stock_purchase_lines TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_stock_purchase_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_stock_no_change();

CREATE TABLE dk_stock_moves (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  -- The id of the request, of the record that a device made, or of the message about an order.
  change_id uuid NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('bought', 'taken_back', 'counted', 'wasted', 'used', 'put_back')),
  -- More is positive. What a count found missing or too much.
  amount bigint NOT NULL,
  -- It happened before a count that was saved already, which had seen it. It changes nothing now.
  in_count boolean NOT NULL,
  -- What somebody counted.
  counted bigint CHECK (counted >= 0),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  purchase_id uuid,
  order_line_id uuid,
  -- Null for an owner signed in by email, and for what an order used.
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_stock_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((counted IS NOT NULL) = (kind = 'counted')),
  CHECK ((reason IS NOT NULL) = (kind = 'wasted')),
  CHECK ((purchase_id IS NOT NULL) = (kind IN ('bought', 'taken_back'))),
  CHECK ((order_line_id IS NOT NULL) = (kind IN ('used', 'put_back'))),
  CHECK (kind NOT IN ('bought', 'put_back') OR amount > 0),
  CHECK (kind NOT IN ('taken_back', 'wasted', 'used') OR amount < 0)
);
CREATE INDEX dk_stock_moves_item ON dk_stock_moves (tenant_id, item_id, at DESC, id);
CREATE INDEX dk_stock_moves_change ON dk_stock_moves (tenant_id, change_id);
CREATE INDEX dk_stock_moves_counted ON dk_stock_moves (tenant_id, item_id, at DESC)
  WHERE kind = 'counted';
CREATE INDEX dk_stock_moves_wasted ON dk_stock_moves (tenant_id, at DESC) WHERE kind = 'wasted';
-- An order line takes something out once and puts it back once, whatever arrives twice.
CREATE UNIQUE INDEX dk_stock_moves_once ON dk_stock_moves (tenant_id, order_line_id, item_id, kind)
  WHERE order_line_id IS NOT NULL;
SELECT app.protect('dk_stock_moves');
GRANT SELECT, INSERT ON dk_stock_moves TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_stock_moves
  FOR EACH STATEMENT EXECUTE FUNCTION dk_stock_no_change();

CREATE FUNCTION dk_stock_add_up() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT NEW.in_count AND NEW.amount <> 0 THEN
    UPDATE public.dk_stock_items SET amount = amount + NEW.amount
      WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER add_up AFTER INSERT ON dk_stock_moves
  FOR EACH ROW EXECUTE FUNCTION dk_stock_add_up();

-- What one dish, or one variant of it, uses.
CREATE TABLE dk_stock_recipes (
  tenant_id uuid NOT NULL,
  -- The dish, or its variant.
  id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  -- An order line names its variant and has no id for it.
  variant_name text,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_stock_recipes_dish ON dk_stock_recipes (tenant_id, menu_item_id);
SELECT app.protect('dk_stock_recipes');
GRANT SELECT, INSERT, UPDATE (menu_item_id, variant_name, updated_at), DELETE
  ON dk_stock_recipes TO flicker_app;

CREATE TABLE dk_stock_recipe_parts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  recipe_id uuid NOT NULL,
  position integer NOT NULL,
  item_id uuid NOT NULL,
  -- For one piece, or for one kilogram of a dish sold by weight.
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 1000000000),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, recipe_id, item_id),
  FOREIGN KEY (tenant_id, recipe_id) REFERENCES dk_stock_recipes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_stock_items (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_stock_recipe_parts_item ON dk_stock_recipe_parts (tenant_id, item_id);
SELECT app.protect('dk_stock_recipe_parts');
GRANT SELECT, INSERT, DELETE ON dk_stock_recipe_parts TO flicker_app;

-- Every order line that was looked at, also those of dishes without a recipe. A recipe made later
-- never reaches back to what was sold before it.
CREATE TABLE dk_stock_order_lines (
  tenant_id uuid NOT NULL,
  -- The line.
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  seen_at timestamptz NOT NULL,
  put_back_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_stock_order_lines');
GRANT SELECT, INSERT, UPDATE (put_back_at) ON dk_stock_order_lines TO flicker_app;
