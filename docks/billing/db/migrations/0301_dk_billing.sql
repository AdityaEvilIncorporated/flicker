-- Bills (T-090). Everything here is only ever added. The app has no right to change or delete a row,
-- and the triggers below stop everybody else. A void, a refund or a correction is a row of its own.
-- Links are checked at the end of a transaction.

CREATE FUNCTION dk_billing_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'A bill cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- What a bill says about the restaurant, copied from its legal details when they change. A bill keeps
-- pointing at the copy that was true on its day.
CREATE TABLE dk_billing_businesses (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- What guests know it by.
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 200),
  address text NOT NULL CHECK (length(btrim(address)) BETWEEN 1 AND 400),
  -- Empty: not registered for GST.
  gstin text CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  fssai text NOT NULL CHECK (fssai ~ '^[1-9][0-9]{13}$'),
  -- Came with an offline bill whose copy the server no longer had. Never used for a new bill.
  from_device boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_billing_businesses');
GRANT SELECT, INSERT ON dk_billing_businesses TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_businesses
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- How the restaurant taxes and rounds. Each change adds a row, and the newest counts for new bills.
CREATE TABLE dk_billing_tax_rules (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  regime text NOT NULL CHECK (regime IN ('regular', 'composition', 'unregistered')),
  -- For what staff type without a tax. Items from the menu bring their own.
  typed_tax_class text NOT NULL CHECK (length(typed_tax_class) BETWEEN 1 AND 40),
  round_to_rupee boolean NOT NULL,
  -- Up to this percent of the bill a cashier gives a discount alone.
  discount_limit_percent integer NOT NULL CHECK (discount_limit_percent BETWEEN 0 AND 100),
  -- What staff may add once the diner agrees. Empty: the restaurant takes none.
  service_charge_percent integer CHECK (service_charge_percent BETWEEN 1 AND 20),
  service_charge_tax_class text CHECK (length(service_charge_tax_class) BETWEEN 1 AND 40),
  from_device boolean NOT NULL DEFAULT false,
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(service_charge_percent, service_charge_tax_class) IN (0, 2))
);
SELECT app.protect('dk_billing_tax_rules');
GRANT SELECT, INSERT ON dk_billing_tax_rules TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_tax_rules
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- What the numbers of a device begin with. It belongs to that device for ever. The first is the
-- device's own letters. A device that has lost its memory, or one set up after a restore, gets those
-- letters with a code behind them, because nobody can say which numbers are already on paper.
CREATE TABLE dk_billing_series (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  device_id uuid NOT NULL,
  series text NOT NULL CHECK (series ~ '^[A-HJ-NP-Z]{1,3}([0-9A-HJKMNP-TV-Z]{3})?$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, series),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_billing_series_device ON dk_billing_series (tenant_id, device_id, created_at);
SELECT app.protect('dk_billing_series');
GRANT SELECT, INSERT ON dk_billing_series TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_series
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

CREATE TABLE dk_billing_bills (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  series text NOT NULL,
  -- April to March in India: 2627.
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}$'),
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 9999999),
  -- As printed. GST allows 16 characters.
  number text NOT NULL CHECK (length(number) <= 16),
  business_id uuid NOT NULL,
  rules_id uuid NOT NULL,
  regime text NOT NULL CHECK (regime IN ('regular', 'composition', 'unregistered')),
  -- The day in India.
  day date NOT NULL,
  -- Such as a table's name or a token.
  label text CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  line_count integer NOT NULL CHECK (line_count BETWEEN 1 AND 1000),
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 0),
  discount_kind text CHECK (discount_kind IN ('percent', 'amount')),
  -- Whole percent, or paise.
  discount_value bigint CHECK (discount_value > 0),
  discount_paise bigint NOT NULL CHECK (discount_paise BETWEEN 0 AND subtotal_paise),
  discount_reason text CHECK (length(btrim(discount_reason)) BETWEEN 1 AND 120),
  -- The manager whose PIN allowed the discount.
  discount_approved_by uuid,
  -- Empty unless staff added it after the diner agreed. By whom and when is always kept.
  service_charge_percent integer CHECK (service_charge_percent BETWEEN 1 AND 20),
  service_charge_paise bigint CHECK (service_charge_paise >= 0),
  service_charge_tax_class text CHECK (length(service_charge_tax_class) BETWEEN 1 AND 40),
  service_charge_cgst_paise bigint CHECK (service_charge_cgst_paise >= 0),
  service_charge_sgst_paise bigint CHECK (service_charge_sgst_paise >= 0),
  service_charge_by uuid,
  service_charge_agreed_at timestamptz,
  -- With the service charge.
  taxable_paise bigint NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  vat_paise bigint NOT NULL CHECK (vat_paise >= 0),
  round_to_rupee boolean NOT NULL,
  round_off_paise integer NOT NULL CHECK (round_off_paise BETWEEN -50 AND 50),
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  -- The voided bill that this one is there instead of.
  corrects_bill_id uuid,
  staff_id uuid NOT NULL,
  device_id uuid NOT NULL,
  made_offline boolean NOT NULL DEFAULT false,
  issued_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, series, financial_year, sequence),
  UNIQUE (tenant_id, id, line_count),
  UNIQUE (tenant_id, corrects_bill_id),
  CHECK (number = series || '/' || financial_year || '/'
         || lpad(sequence::text, greatest(length(sequence::text), least(6, 10 - length(series))), '0')),
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + vat_paise + round_off_paise),
  CHECK (round_to_rupee OR round_off_paise = 0),
  CHECK (num_nulls(discount_kind, discount_value, discount_reason) IN (0, 3)),
  CHECK (discount_kind IS NOT NULL OR (discount_paise = 0 AND discount_approved_by IS NULL)),
  CHECK (num_nulls(service_charge_percent, service_charge_paise, service_charge_tax_class,
                   service_charge_cgst_paise, service_charge_sgst_paise, service_charge_by,
                   service_charge_agreed_at) IN (0, 7)),
  FOREIGN KEY (tenant_id, business_id) REFERENCES dk_billing_businesses (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, rules_id) REFERENCES dk_billing_tax_rules (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, corrects_bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_billing_bills_newest ON dk_billing_bills (tenant_id, issued_at DESC, id DESC);
CREATE INDEX dk_billing_bills_day ON dk_billing_bills (tenant_id, day);
SELECT app.protect('dk_billing_bills');
GRANT SELECT, INSERT ON dk_billing_bills TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_bills
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

CREATE TABLE dk_billing_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL,
  position integer NOT NULL,
  -- The bill's own count, so that nothing can be added to a bill later.
  line_count integer NOT NULL,
  -- Where it came from. Empty for what staff typed on the bill.
  order_id uuid,
  order_line_id uuid,
  -- An order's line is on one bill. Once that bill is void it can be on another, as turn 2, and so on.
  -- Empty with an order's line only on a second bill for it that was void from the start.
  turn integer CHECK (turn >= 1),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  variant_name text CHECK (length(btrim(variant_name)) BETWEEN 1 AND 120),
  choices jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(choices) = 'array'),
  unit text NOT NULL CHECK (unit IN ('piece', 'gram')),
  -- Pieces or grams.
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  -- For one piece or one kilogram.
  unit_paise bigint NOT NULL CHECK (unit_paise BETWEEN 0 AND 1000000000),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 0 AND 1000000000000),
  tax_class text NOT NULL CHECK (length(tax_class) BETWEEN 1 AND 40),
  -- Its share of the bill's discount.
  discount_paise bigint NOT NULL CHECK (discount_paise BETWEEN 0 AND amount_paise),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 0 AND amount_paise - discount_paise),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  vat_paise bigint NOT NULL CHECK (vat_paise >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id, position),
  CHECK (position BETWEEN 1 AND line_count),
  CHECK (num_nulls(order_id, order_line_id) IN (0, 2)),
  CHECK (turn IS NULL OR order_line_id IS NOT NULL),
  CHECK (CASE unit WHEN 'piece' THEN amount_paise = unit_paise * quantity
                   ELSE abs(amount_paise * 1000 - unit_paise * quantity) <= 500 END),
  FOREIGN KEY (tenant_id, bill_id, line_count) REFERENCES dk_billing_bills (tenant_id, id, line_count)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_billing_lines_order_line
  ON dk_billing_lines (tenant_id, order_line_id, turn);
CREATE INDEX dk_billing_lines_order ON dk_billing_lines (tenant_id, order_id)
  WHERE order_id IS NOT NULL;
SELECT app.protect('dk_billing_lines');
GRANT SELECT, INSERT ON dk_billing_lines TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- The bill no longer counts. It keeps its number and everything on it.
CREATE TABLE dk_billing_voids (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  -- duplicate: made without internet for an order that another device had billed.
  kind text NOT NULL CHECK (kind IN ('void', 'correction', 'duplicate')),
  -- The bill that counts instead.
  other_bill_id uuid,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  voided_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id),
  CHECK ((kind = 'void') = (other_bill_id IS NULL)),
  CHECK (other_bill_id <> bill_id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, other_bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_billing_voids');
GRANT SELECT, INSERT ON dk_billing_voids TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_voids
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

CREATE TABLE dk_billing_refunds (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  device_id uuid,
  approved_by uuid,
  refunded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_billing_refunds_bill ON dk_billing_refunds (tenant_id, bill_id);
SELECT app.protect('dk_billing_refunds');
GRANT SELECT, INSERT ON dk_billing_refunds TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_refunds
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- The service charge was taken off a bill that is already made: what the bill is less by.
CREATE TABLE dk_billing_charge_removals (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  taxable_paise bigint NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  round_off_paise integer NOT NULL CHECK (round_off_paise BETWEEN -100 AND 100),
  staff_id uuid,
  device_id uuid,
  removed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id),
  CHECK (amount_paise = taxable_paise + cgst_paise + sgst_paise + round_off_paise),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_billing_charge_removals');
GRANT SELECT, INSERT ON dk_billing_charge_removals TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_charge_removals
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- Who pays how much of one bill. The newest counts, while it still matches what is to be paid.
CREATE TABLE dk_billing_splits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('equal', 'items')),
  payable_paise bigint NOT NULL CHECK (payable_paise >= 0),
  -- For each person the amount, and for `items` the lines they had. No names.
  parts jsonb NOT NULL CHECK (jsonb_typeof(parts) = 'array'),
  staff_id uuid,
  device_id uuid,
  split_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_billing_splits_bill ON dk_billing_splits (tenant_id, bill_id, created_at);
SELECT app.protect('dk_billing_splits');
GRANT SELECT, INSERT ON dk_billing_splits TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_splits
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- The app checks all of these first and says why. They hold also if it ever forgets to. Whoever adds
-- something to a bill waits for the others, so what is read here is what is saved.

CREATE FUNCTION dk_billing_check_line() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.turn IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.dk_billing_lines l
     WHERE l.tenant_id = NEW.tenant_id AND l.order_line_id = NEW.order_line_id
       AND l.turn IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.dk_billing_voids v
                        WHERE v.tenant_id = l.tenant_id AND v.bill_id = l.bill_id)
  ) THEN
    RAISE EXCEPTION 'This is already on a bill' USING ERRCODE = 'unique_violation';
  END IF;
  IF NEW.turn IS NULL AND NEW.order_line_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.dk_billing_voids v
     WHERE v.tenant_id = NEW.tenant_id AND v.bill_id = NEW.bill_id AND v.kind = 'duplicate'
  ) THEN
    RAISE EXCEPTION 'Only a second bill can leave out the turn' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_line BEFORE INSERT ON dk_billing_lines
  FOR EACH ROW EXECUTE FUNCTION dk_billing_check_line();

CREATE FUNCTION dk_billing_check_less() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  still bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'billing:' || NEW.tenant_id || ':bill:' || NEW.bill_id, 0));
  IF EXISTS (SELECT 1 FROM public.dk_billing_voids v
              WHERE v.tenant_id = NEW.tenant_id AND v.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'The bill is void' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.total_paise
         - (SELECT coalesce(sum(r.amount_paise), 0) FROM public.dk_billing_refunds r
             WHERE r.tenant_id = b.tenant_id AND r.bill_id = b.id)
         - (SELECT coalesce(sum(c.amount_paise), 0) FROM public.dk_billing_charge_removals c
             WHERE c.tenant_id = b.tenant_id AND c.bill_id = b.id)
    INTO still FROM public.dk_billing_bills b
   WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.bill_id;
  IF NEW.amount_paise > still THEN
    RAISE EXCEPTION 'More than the bill' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_refund BEFORE INSERT ON dk_billing_refunds
  FOR EACH ROW EXECUTE FUNCTION dk_billing_check_less();
CREATE TRIGGER check_removal BEFORE INSERT ON dk_billing_charge_removals
  FOR EACH ROW EXECUTE FUNCTION dk_billing_check_less();

CREATE FUNCTION dk_billing_check_void() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'billing:' || NEW.tenant_id || ':bill:' || NEW.bill_id, 0));
  IF EXISTS (SELECT 1 FROM public.dk_billing_refunds r
              WHERE r.tenant_id = NEW.tenant_id AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'The bill has a refund' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_void BEFORE INSERT ON dk_billing_voids
  FOR EACH ROW EXECUTE FUNCTION dk_billing_check_void();

CREATE FUNCTION dk_billing_check_split() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (SELECT sum((p.value ->> 'amountPaise')::bigint)
        FROM pg_catalog.jsonb_array_elements(NEW.parts) p) IS DISTINCT FROM NEW.payable_paise THEN
    RAISE EXCEPTION 'The parts do not add up' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_split BEFORE INSERT ON dk_billing_splits
  FOR EACH ROW EXECUTE FUNCTION dk_billing_check_split();
