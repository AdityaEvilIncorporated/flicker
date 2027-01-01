-- Staff (T-127): who worked when, the roster and the tips. What somebody did is never lost: each
-- change to an entry is a row of its own. No place is kept, and no pay.

CREATE FUNCTION dk_staff_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Staff records cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- One stay, from checking in to checking out, as it counts now.
CREATE TABLE dk_staff_entries (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  staff_id uuid NOT NULL,
  outlet_id uuid,
  -- The day in India on which it began.
  day date NOT NULL,
  in_at timestamptz NOT NULL,
  out_at timestamptz,
  -- A manager took it out, with a reason.
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (out_at > in_at AND out_at <= in_at + interval '24 hours')
);
CREATE INDEX dk_staff_entries_day ON dk_staff_entries (tenant_id, day);
CREATE INDEX dk_staff_entries_person ON dk_staff_entries (tenant_id, staff_id, in_at DESC);
CREATE INDEX dk_staff_entries_open ON dk_staff_entries (tenant_id, in_at)
  WHERE out_at IS NULL AND removed_at IS NULL;
SELECT app.protect('dk_staff_entries');
GRANT SELECT, INSERT, UPDATE (day, in_at, out_at, removed_at) ON dk_staff_entries TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_staff_entries
  FOR EACH STATEMENT EXECUTE FUNCTION dk_staff_no_change();

-- Everything that was ever done to an entry, the first check-in included.
CREATE TABLE dk_staff_changes (
  tenant_id uuid NOT NULL,
  -- The id of the request, or of the record that a device made.
  id uuid NOT NULL,
  entry_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('in', 'out', 'added', 'fixed', 'removed', 'file')),
  -- What the entry said after it.
  in_at timestamptz NOT NULL,
  out_at timestamptz,
  -- How somebody showed that they were there: the code on the screen, the printed one, or the counter.
  how text CHECK (how IN ('code', 'printed', 'counter')),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  -- Null for an owner signed in by email.
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES dk_staff_entries (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((how IS NOT NULL) = (kind IN ('in', 'out'))),
  CHECK ((reason IS NOT NULL) = (kind IN ('added', 'fixed', 'removed')))
);
CREATE INDEX dk_staff_changes_entry ON dk_staff_changes (tenant_id, entry_id, created_at);
SELECT app.protect('dk_staff_changes');
GRANT SELECT, INSERT ON dk_staff_changes TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_staff_changes
  FOR EACH STATEMENT EXECUTE FUNCTION dk_staff_no_change();

-- What the codes to scan are made with. One row for each restaurant.
CREATE TABLE dk_staff_keys (
  tenant_id uuid NOT NULL,
  -- The same as tenant_id, so there is one for each restaurant.
  id uuid NOT NULL,
  -- Never in an export, because of its name.
  code_secret text NOT NULL CHECK (length(code_secret) >= 43),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_staff_keys');
GRANT SELECT, INSERT ON dk_staff_keys TO flicker_app;

-- The devices that stand in the restaurant. They show the code while locked, and a PIN is enough there.
CREATE TABLE dk_staff_points (
  tenant_id uuid NOT NULL,
  -- The device.
  id uuid NOT NULL,
  is_on boolean NOT NULL,
  changed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_staff_points');
GRANT SELECT, INSERT, UPDATE (is_on, changed_at) ON dk_staff_points TO flicker_app;

-- The roster. Staff see what was published, and the other columns are the plan being made.
CREATE TABLE dk_staff_shifts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  staff_id uuid NOT NULL,
  day date NOT NULL,
  -- Minutes of that day in India. An end past 1440 is the next morning. Null: taken off the plan.
  from_minute integer,
  to_minute integer,
  published_from integer,
  published_to integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((from_minute IS NULL) = (to_minute IS NULL)),
  CHECK ((published_from IS NULL) = (published_to IS NULL)),
  CHECK (from_minute BETWEEN 0 AND 1439 AND to_minute > from_minute AND to_minute <= from_minute + 960),
  CHECK (published_from BETWEEN 0 AND 1439 AND published_to > published_from
    AND published_to <= published_from + 960)
);
CREATE INDEX dk_staff_shifts_day ON dk_staff_shifts (tenant_id, day);
CREATE INDEX dk_staff_shifts_person ON dk_staff_shifts (tenant_id, staff_id, day);
SELECT app.protect('dk_staff_shifts');
GRANT SELECT, INSERT, UPDATE (from_minute, to_minute, published_from, published_to)
  ON dk_staff_shifts TO flicker_app;

-- The tips of a day. A new split takes the place of the one before, which stays.
CREATE TABLE dk_staff_tips (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  day date NOT NULL,
  upi_paise bigint NOT NULL CHECK (upi_paise >= 0),
  cash_paise bigint NOT NULL CHECK (cash_paise >= 0),
  way text NOT NULL CHECK (way IN ('equal', 'hours')),
  by_staff_id uuid,
  at timestamptz NOT NULL,
  replaced_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (upi_paise + cash_paise > 0)
);
CREATE UNIQUE INDEX dk_staff_tips_one_a_day ON dk_staff_tips (tenant_id, day) WHERE replaced_at IS NULL;
SELECT app.protect('dk_staff_tips');
GRANT SELECT, INSERT, UPDATE (replaced_at) ON dk_staff_tips TO flicker_app;

CREATE FUNCTION dk_staff_only_replaced() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.replaced_at IS NOT NULL OR NEW.replaced_at IS NULL
    OR pg_catalog.to_jsonb(NEW) - 'replaced_at' IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - 'replaced_at' THEN
    RAISE EXCEPTION 'Tips can only be replaced, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_replaced BEFORE UPDATE ON dk_staff_tips
  FOR EACH ROW EXECUTE FUNCTION dk_staff_only_replaced();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_staff_tips
  FOR EACH STATEMENT EXECUTE FUNCTION dk_staff_no_change();

CREATE TABLE dk_staff_tip_shares (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  tip_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  -- What they had worked that day when it was shared.
  minutes integer NOT NULL CHECK (minutes >= 0),
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tip_id, staff_id),
  FOREIGN KEY (tenant_id, tip_id) REFERENCES dk_staff_tips (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_staff_tip_shares_person ON dk_staff_tip_shares (tenant_id, staff_id);
SELECT app.protect('dk_staff_tip_shares');
GRANT SELECT, INSERT ON dk_staff_tip_shares TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_staff_tip_shares
  FOR EACH STATEMENT EXECUTE FUNCTION dk_staff_no_change();

-- Who is meant by a name or number in the file of a fingerprint machine, asked once.
CREATE TABLE dk_staff_file_names (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 80),
  staff_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, file_name)
);
SELECT app.protect('dk_staff_file_names');
GRANT SELECT, INSERT, UPDATE (staff_id) ON dk_staff_file_names TO flicker_app;
