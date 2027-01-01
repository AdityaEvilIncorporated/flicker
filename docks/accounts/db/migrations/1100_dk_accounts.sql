-- Accounts (T-129): what the restaurant spent, and what customers pay later. Records are only ever
-- added. A wrong one is taken back with a reason and stays.

CREATE FUNCTION dk_accounts_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Accounts cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- Photos of receipts. Small JPEGs only: they share the server's disk and are in every backup.
CREATE TABLE dk_accounts_photos (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 61440),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_accounts_photos');
-- One that was sent and never used is deleted after a day. The key below keeps the others.
GRANT SELECT, INSERT, DELETE ON dk_accounts_photos TO flicker_app;

CREATE TABLE dk_accounts_expenses (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- The day in India it belongs to.
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ingredients', 'salaries', 'rent', 'power', 'supplies',
                                     'repairs', 'advertising', 'fees', 'other')),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 1000000000000),
  paid_by text NOT NULL CHECK (paid_by IN ('cash', 'upi', 'card', 'bank')),
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 120),
  photo_id uuid,
  -- Null for an owner signed in by email.
  by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  taken_back_at timestamptz,
  taken_back_by uuid,
  taken_back_reason text CHECK (length(btrim(taken_back_reason)) BETWEEN 1 AND 120),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, photo_id) REFERENCES dk_accounts_photos (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((taken_back_at IS NULL) = (taken_back_reason IS NULL))
);
CREATE INDEX dk_accounts_expenses_day ON dk_accounts_expenses (tenant_id, day DESC, id DESC);
CREATE INDEX dk_accounts_expenses_photo ON dk_accounts_expenses (tenant_id, photo_id)
  WHERE photo_id IS NOT NULL;
SELECT app.protect('dk_accounts_expenses');
GRANT SELECT, INSERT, UPDATE (taken_back_at, taken_back_by, taken_back_reason)
  ON dk_accounts_expenses TO flicker_app;
CREATE FUNCTION dk_accounts_only_taken_back() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.taken_back_at IS NOT NULL OR NEW.taken_back_at IS NULL THEN
    RAISE EXCEPTION 'An expense can only be taken back, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_taken_back BEFORE UPDATE ON dk_accounts_expenses
  FOR EACH ROW EXECUTE FUNCTION dk_accounts_only_taken_back();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_accounts_expenses
  FOR EACH STATEMENT EXECUTE FUNCTION dk_accounts_no_change();

-- Who may pay later, and how much they may owe. The name is only in the restaurant's customer list.
CREATE TABLE dk_accounts_customers (
  tenant_id uuid NOT NULL,
  -- The customer.
  id uuid NOT NULL,
  limit_paise bigint NOT NULL CHECK (limit_paise BETWEEN 0 AND 1000000000000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_accounts_customers');
GRANT SELECT, INSERT, UPDATE (limit_paise) ON dk_accounts_customers TO flicker_app;

-- What a customer owes is the sum of these, and is kept nowhere else.
CREATE TABLE dk_accounts_entries (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- `owed`: typed, such as from a notebook. `bill_less`: some of a bill came off again.
  kind text NOT NULL CHECK (kind IN ('bill', 'bill_less', 'owed', 'paid', 'taken_back')),
  -- More owed is positive.
  amount_paise bigint NOT NULL CHECK (abs(amount_paise) BETWEEN 1 AND 1000000000000),
  bill_id uuid,
  bill_number text CHECK (length(bill_number) BETWEEN 1 AND 30),
  paid_by text CHECK (paid_by IN ('cash', 'upi', 'card', 'bank')),
  -- The entry that was a mistake. It counts no more, because this one is the opposite of it.
  entry_id uuid,
  -- What somebody wrote, or why it was taken back. Emptied when the customer is deleted.
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 120),
  by_staff_id uuid,
  -- The manager whose PIN allowed more than the limit.
  approved_by uuid,
  at timestamptz NOT NULL,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entry_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES dk_accounts_customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, entry_id) REFERENCES dk_accounts_entries (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((kind IN ('bill', 'bill_less')) = (bill_id IS NOT NULL)),
  CHECK ((bill_id IS NULL) = (bill_number IS NULL)),
  CHECK ((kind = 'paid') = (paid_by IS NOT NULL)),
  CHECK ((kind = 'taken_back') = (entry_id IS NOT NULL)),
  CHECK (kind NOT IN ('bill', 'owed') OR amount_paise > 0),
  CHECK (kind NOT IN ('bill_less', 'paid') OR amount_paise < 0)
);
CREATE INDEX dk_accounts_entries_customer ON dk_accounts_entries (tenant_id, customer_id, created_at DESC, id DESC);
CREATE INDEX dk_accounts_entries_bill ON dk_accounts_entries (tenant_id, bill_id) WHERE bill_id IS NOT NULL;
SELECT app.protect('dk_accounts_entries');
GRANT SELECT, INSERT, UPDATE (note) ON dk_accounts_entries TO flicker_app;
CREATE FUNCTION dk_accounts_only_forget() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.note IS NOT NULL
     OR pg_catalog.to_jsonb(NEW) - 'note' IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - 'note' THEN
    RAISE EXCEPTION 'An entry cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_forget BEFORE UPDATE ON dk_accounts_entries
  FOR EACH ROW EXECUTE FUNCTION dk_accounts_only_forget();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_accounts_entries
  FOR EACH STATEMENT EXECUTE FUNCTION dk_accounts_no_change();
SELECT app.forget_with_customer('dk_accounts_entries', 'note');
-- As for customers: an emptied note leaves its old copy in the file until a clean-up.
ALTER TABLE dk_accounts_entries
  SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);
