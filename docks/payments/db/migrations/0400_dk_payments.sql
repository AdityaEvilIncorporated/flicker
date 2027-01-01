-- What guests paid (T-124). A payment is never changed or deleted. Taking one back and giving money
-- back are rows of their own. No card number is ever here: at most its last four digits.

CREATE FUNCTION dk_payments_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'A payment cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- One row for a bill together with those that corrected it. Its id is the first bill's. It is worked
-- out again after each change, so that open bills can be listed.
CREATE TABLE dk_payments_bills (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- The one that counts now.
  bill_id uuid NOT NULL,
  -- Copies, so that a list needs nobody else.
  number text NOT NULL CHECK (length(number) BETWEEN 1 AND 30),
  label text CHECK (length(label) <= 120),
  day date NOT NULL,
  issued_at timestamptz NOT NULL,
  outlet_id uuid,
  is_void boolean NOT NULL,
  -- What the guests have to pay, less what was refunded.
  owed_paise bigint NOT NULL CHECK (owed_paise >= 0),
  -- What the restaurant has, less what it took back or gave back. Never below 0.
  paid_paise bigint NOT NULL CHECK (paid_paise >= 0),
  -- For each order, how much of it was marked as paid because of this bill.
  settled jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settled) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_bills_open ON dk_payments_bills (tenant_id, issued_at DESC, id DESC)
  WHERE owed_paise <> paid_paise;
SELECT app.protect('dk_payments_bills');
GRANT SELECT, INSERT, UPDATE ON dk_payments_bills TO flicker_app;

CREATE TABLE dk_payments_payments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  -- The row in dk_payments_bills. A bill made without internet can arrive later than its payment.
  group_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  tendered_paise bigint CHECK (tendered_paise IS NULL OR (method = 'cash' AND tendered_paise >= amount_paise)),
  reference text CHECK (CASE method WHEN 'card' THEN reference ~ '^[0-9]{4}$'
                                    WHEN 'upi' THEN reference ~ '^[A-Za-z0-9]{4,35}$'
                                    ELSE reference IS NULL END),
  share_index integer CHECK (share_index BETWEEN 0 AND 499),
  staff_id uuid NOT NULL,
  device_id uuid NOT NULL,
  outlet_id uuid,
  made_offline boolean NOT NULL,
  -- When it was taken, by the device's clock if it had no internet, and that day in India.
  taken_at timestamptz NOT NULL,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_payments_group ON dk_payments_payments (tenant_id, group_id);
CREATE INDEX dk_payments_payments_time ON dk_payments_payments (tenant_id, taken_at DESC, id DESC);
SELECT app.protect('dk_payments_payments');
GRANT SELECT, INSERT, UPDATE (group_id) ON dk_payments_payments TO flicker_app;

-- Only which bill it counts for can change, when two bills turn out to be for the same food.
CREATE FUNCTION dk_payments_same_money() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF pg_catalog.to_jsonb(NEW) - 'group_id' IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - 'group_id' THEN
    RAISE EXCEPTION 'A payment cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER same_money BEFORE UPDATE ON dk_payments_payments
  FOR EACH ROW EXECUTE FUNCTION dk_payments_same_money();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_payments_payments
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();

-- It was a mistake: the money never came, or it was typed wrongly. Always the whole payment.
CREATE TABLE dk_payments_reversals (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  payment_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  reversed_at timestamptz NOT NULL,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, payment_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES dk_payments_payments (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_payments_reversals_time ON dk_payments_reversals (tenant_id, reversed_at);
SELECT app.protect('dk_payments_reversals');
GRANT SELECT, INSERT ON dk_payments_reversals TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_payments_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();

-- Money given back to guests who paid more than their bill comes to now: after a refund or a void, a
-- service charge taken off, or a payment that was too much.
CREATE TABLE dk_payments_returns (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  group_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  staff_id uuid NOT NULL,
  device_id uuid NOT NULL,
  outlet_id uuid,
  returned_at timestamptz NOT NULL,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_returns_group ON dk_payments_returns (tenant_id, group_id);
CREATE INDEX dk_payments_returns_time ON dk_payments_returns (tenant_id, returned_at);
SELECT app.protect('dk_payments_returns');
GRANT SELECT, INSERT, UPDATE (group_id) ON dk_payments_returns TO flicker_app;
CREATE TRIGGER same_money BEFORE UPDATE ON dk_payments_returns
  FOR EACH ROW EXECUTE FUNCTION dk_payments_same_money();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_payments_returns
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();

-- Where UPI money goes. Each change adds a row and the newest counts, so that nobody can change it
-- without a trace.
CREATE TABLE dk_payments_settings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Empty: no UPI code is shown.
  upi_id text CHECK (length(upi_id) <= 320 AND upi_id ~ '^[A-Za-z0-9._-]{2,255}@[A-Za-z][A-Za-z0-9.-]{1,63}$'),
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_settings_newest ON dk_payments_settings (tenant_id, created_at DESC);
SELECT app.protect('dk_payments_settings');
GRANT SELECT, INSERT ON dk_payments_settings TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_payments_settings
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();
