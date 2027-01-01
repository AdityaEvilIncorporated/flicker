-- Bar (T-132): alcohol with its own tax and bills, tabs, and what is left in the bottles.
-- None of this is under GST, and nothing here is ever part of a GST bill. Amounts are millilitres.

CREATE FUNCTION dk_bar_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Bar records cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- What the owner typed: the legal age, the selling hours, the licence. The newest row counts.
CREATE TABLE dk_bar_rules (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  legal_age integer NOT NULL CHECK (legal_age BETWEEN 18 AND 40),
  -- Seven entries from Sunday: null, or when selling starts and ends in minutes of the day in India.
  hours jsonb NOT NULL CHECK (jsonb_typeof(hours) = 'array' AND jsonb_array_length(hours) = 7),
  -- The tax is already inside the prices.
  tax_inside boolean NOT NULL,
  licence text CHECK (length(btrim(licence)) BETWEEN 1 AND 60),
  by_staff_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_bar_rules_newest ON dk_bar_rules (tenant_id, created_at DESC);
SELECT app.protect('dk_bar_rules');
GRANT SELECT, INSERT ON dk_bar_rules TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_bar_rules
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

CREATE TABLE dk_bar_dry_days (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  day date NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_bar_dry_days_day ON dk_bar_dry_days (tenant_id, day) WHERE removed_at IS NULL;
SELECT app.protect('dk_bar_dry_days');
GRANT SELECT, INSERT, UPDATE (removed_at) ON dk_bar_dry_days TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_dry_days
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

CREATE TABLE dk_bar_drinks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('spirit', 'beer', 'wine', 'other')),
  -- The state's tax in hundredths of a percent, as the owner typed it. 0: none.
  tax_bp integer NOT NULL CHECK (tax_bp BETWEEN 0 AND 9999),
  -- How much one bottle, can or keg holds. Null: its bottles are not counted, such as a cocktail's.
  bottle_ml integer CHECK (bottle_ml BETWEEN 1 AND 100000),
  -- The sums of its movements, kept by the trigger below. All of it, and the bottles still closed.
  ml bigint NOT NULL DEFAULT 0,
  closed_bottles bigint NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_bar_drinks_name ON dk_bar_drinks (tenant_id, lower(name))
  WHERE archived_at IS NULL;
SELECT app.protect('dk_bar_drinks');
GRANT SELECT, INSERT, UPDATE (name, kind, tax_bp, bottle_ml, ml, closed_bottles, archived_at)
  ON dk_bar_drinks TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_drinks
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

-- Peg, large, pint, bottle: what is poured and what it costs.
CREATE TABLE dk_bar_sizes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  drink_id uuid NOT NULL,
  position integer NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  -- Null only for a drink whose bottles are not counted.
  ml integer CHECK (ml BETWEEN 1 AND 100000),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 1000000000),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, drink_id) REFERENCES dk_bar_drinks (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_bar_sizes_drink ON dk_bar_sizes (tenant_id, drink_id, position);
SELECT app.protect('dk_bar_sizes');
GRANT SELECT, INSERT, UPDATE (position, name, ml, price_paise, archived_at) ON dk_bar_sizes
  TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_sizes
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

CREATE TABLE dk_bar_tabs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Whose tab it is, in staff's words. It may be a person's name, so it goes when the tab ends.
  label text CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  table_name text CHECK (length(btrim(table_name)) BETWEEN 1 AND 60),
  -- Who looked at the guests' age, when, and which age counted then. Never a document or its number.
  age_checked_at timestamptz NOT NULL,
  age_checked_by uuid,
  legal_age integer NOT NULL,
  opened_by uuid,
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (closed_at IS NULL OR label IS NULL)
);
CREATE INDEX dk_bar_tabs_open ON dk_bar_tabs (tenant_id, opened_at DESC) WHERE closed_at IS NULL;
SELECT app.protect('dk_bar_tabs');
GRANT SELECT, INSERT, UPDATE (label, table_name, closed_at) ON dk_bar_tabs TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_tabs
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

-- What was poured onto a tab, with the name, price and tax of that moment.
CREATE TABLE dk_bar_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  tab_id uuid NOT NULL,
  -- The request, or the record that a device made. Everything poured together has the same one.
  round_id uuid NOT NULL,
  position integer NOT NULL,
  drink_id uuid NOT NULL,
  size_id uuid NOT NULL,
  name text NOT NULL,
  size_name text NOT NULL,
  ml integer,
  count integer NOT NULL CHECK (count BETWEEN 1 AND 99),
  unit_paise bigint NOT NULL CHECK (unit_paise BETWEEN 0 AND 1000000000),
  tax_class text NOT NULL CHECK (tax_class = 'exempt' OR tax_class ~ '^vat_[1-9][0-9]{0,3}(_incl)?$'),
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  removed_by uuid,
  removed_reason text CHECK (length(btrim(removed_reason)) BETWEEN 1 AND 120),
  -- The manager whose PIN allowed it, if whoever did it may not do it alone.
  removed_approved_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tab_id) REFERENCES dk_bar_tabs (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((removed_at IS NULL) = (removed_reason IS NULL))
);
CREATE INDEX dk_bar_lines_tab ON dk_bar_lines (tenant_id, tab_id, at, position);
CREATE INDEX dk_bar_lines_round ON dk_bar_lines (tenant_id, round_id);
SELECT app.protect('dk_bar_lines');
GRANT SELECT, INSERT, UPDATE (removed_at, removed_by, removed_reason, removed_approved_by)
  ON dk_bar_lines TO flicker_app;
CREATE FUNCTION dk_bar_only_removed() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  may text[] := ARRAY['removed_at', 'removed_by', 'removed_reason', 'removed_approved_by'];
BEGIN
  IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
    OR to_jsonb(NEW) - may <> to_jsonb(OLD) - may THEN
    RAISE EXCEPTION 'A drink can only be taken off a tab, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_removed BEFORE UPDATE ON dk_bar_lines
  FOR EACH ROW EXECUTE FUNCTION dk_bar_only_removed();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

-- A bill for alcohol, outside GST. It keeps copies and is never changed: it is paid once, and may
-- become void once.
CREATE TABLE dk_bar_bills (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  tab_id uuid NOT NULL,
  series text NOT NULL,
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}$'),
  sequence integer NOT NULL CHECK (sequence > 0),
  number text NOT NULL CHECK (length(number) <= 16),
  -- Put back from a backup, the database is another one and may have forgotten bills on paper.
  made_in text NOT NULL DEFAULT app.this_database(),
  -- The restaurant's name, address and licence as they were.
  seller jsonb NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  taxes jsonb NOT NULL CHECK (jsonb_typeof(taxes) = 'array'),
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 0),
  taxable_paise bigint NOT NULL CHECK (taxable_paise >= 0),
  tax_paise bigint NOT NULL CHECK (tax_paise >= 0),
  round_off_paise bigint NOT NULL CHECK (round_off_paise BETWEEN -50 AND 50),
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  by_staff_id uuid,
  device_id uuid,
  issued_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  paid_at timestamptz,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text CHECK (length(btrim(void_reason)) BETWEEN 1 AND 120),
  void_approved_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, series, financial_year, sequence),
  FOREIGN KEY (tenant_id, tab_id) REFERENCES dk_bar_tabs (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK (taxable_paise + tax_paise + round_off_paise = total_paise),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
-- One bill that counts for each tab, whatever two tills do at once.
CREATE UNIQUE INDEX dk_bar_bills_tab ON dk_bar_bills (tenant_id, tab_id) WHERE voided_at IS NULL;
CREATE INDEX dk_bar_bills_issued ON dk_bar_bills (tenant_id, issued_at DESC, id DESC);
SELECT app.protect('dk_bar_bills');
GRANT SELECT, INSERT, UPDATE (paid_at, voided_at, voided_by, void_reason, void_approved_by)
  ON dk_bar_bills TO flicker_app;
CREATE FUNCTION dk_bar_only_paid_or_void() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  may text[] := ARRAY['paid_at', 'voided_at', 'voided_by', 'void_reason', 'void_approved_by'];
BEGIN
  IF OLD.voided_at IS NOT NULL
    OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at)
    OR to_jsonb(NEW) - may <> to_jsonb(OLD) - may THEN
    RAISE EXCEPTION 'A bar bill can only be paid once and become void once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_paid_or_void BEFORE UPDATE ON dk_bar_bills
  FOR EACH ROW EXECUTE FUNCTION dk_bar_only_paid_or_void();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_bar_bills
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

-- Money for a bill, and money given back when a paid one became void.
CREATE TABLE dk_bar_payments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  change_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('taken', 'given_back')),
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  by_staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id, kind, method),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_bar_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_bar_payments_at ON dk_bar_payments (tenant_id, at);
CREATE INDEX dk_bar_payments_saved ON dk_bar_payments (tenant_id, created_at, id);
SELECT app.protect('dk_bar_payments');
GRANT SELECT, INSERT ON dk_bar_payments TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_bar_payments
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

-- Everything that came into, went out of or was found in the bottles.
CREATE TABLE dk_bar_moves (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  drink_id uuid NOT NULL,
  change_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('received', 'sold', 'put_back', 'spilled', 'counted')),
  -- More is positive.
  ml bigint NOT NULL,
  closed_bottles bigint NOT NULL,
  -- Closed bottles that were opened to pour this.
  opened integer NOT NULL DEFAULT 0 CHECK (opened >= 0),
  -- It happened before a count that was saved already, which had seen it. It changes nothing now.
  in_count boolean NOT NULL,
  -- What somebody counted: all of it, and the closed bottles among it.
  counted_ml bigint CHECK (counted_ml >= 0),
  counted_closed bigint CHECK (counted_closed >= 0),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  line_id uuid,
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, drink_id) REFERENCES dk_bar_drinks (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((counted_ml IS NOT NULL) = (kind = 'counted')),
  CHECK ((counted_closed IS NOT NULL) = (kind = 'counted')),
  CHECK ((reason IS NOT NULL) = (kind = 'spilled')),
  CHECK ((line_id IS NOT NULL) = (kind IN ('sold', 'put_back'))),
  CHECK (kind NOT IN ('received', 'put_back') OR ml > 0),
  CHECK (kind NOT IN ('sold', 'spilled') OR ml < 0)
);
CREATE INDEX dk_bar_moves_drink ON dk_bar_moves (tenant_id, drink_id, at DESC, id DESC);
CREATE INDEX dk_bar_moves_change ON dk_bar_moves (tenant_id, change_id);
CREATE INDEX dk_bar_moves_counted ON dk_bar_moves (tenant_id, drink_id, at DESC)
  WHERE kind = 'counted';
-- A drink on a tab is poured once and put back once, whatever arrives twice.
CREATE UNIQUE INDEX dk_bar_moves_once ON dk_bar_moves (tenant_id, line_id, kind)
  WHERE line_id IS NOT NULL;
SELECT app.protect('dk_bar_moves');
GRANT SELECT, INSERT ON dk_bar_moves TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_bar_moves
  FOR EACH STATEMENT EXECUTE FUNCTION dk_bar_no_change();

CREATE FUNCTION dk_bar_add_up() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT NEW.in_count THEN
    UPDATE public.dk_bar_drinks
       SET ml = ml + NEW.ml, closed_bottles = closed_bottles + NEW.closed_bottles
     WHERE tenant_id = NEW.tenant_id AND id = NEW.drink_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER add_up AFTER INSERT ON dk_bar_moves
  FOR EACH ROW EXECUTE FUNCTION dk_bar_add_up();
