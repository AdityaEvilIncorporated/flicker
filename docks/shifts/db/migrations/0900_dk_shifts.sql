-- Shifts and cash (T-125). A closed shift never changes. What was typed wrongly is marked as taken back
-- and stays.

CREATE FUNCTION dk_shifts_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Cash records cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

-- One row for each restaurant. Whoever changes anything here locks it first, so they take turns.
CREATE TABLE dk_shifts_accounts (
  tenant_id uuid NOT NULL,
  -- The same as tenant_id, so there is one for each restaurant.
  id uuid NOT NULL,
  -- Cash that moved before this is nobody's concern here. Set when the first shift is opened.
  counting_since timestamptz NOT NULL,
  -- How far the cash in Payments has been read, by when it was saved there.
  read_until timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_shifts_accounts');
GRANT SELECT, INSERT, UPDATE ON dk_shifts_accounts TO flicker_app;

CREATE TABLE dk_shifts_shifts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- The counter. One device, one drawer.
  device_id uuid NOT NULL,
  device_name text NOT NULL CHECK (length(device_name) BETWEEN 1 AND 120),
  outlet_id uuid,
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL,
  opening_paise bigint NOT NULL CHECK (opening_paise >= 0),
  made_offline boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- From here on empty until it is closed, and then fixed.
  -- The change that closed it, so that a repeat is known.
  close_id uuid,
  -- Null for an owner without a device.
  closed_by uuid,
  closed_at timestamptz,
  -- That day in India.
  day date,
  counted_paise bigint CHECK (counted_paise >= 0),
  -- What was known when it was closed: guests' cash less what was taken back or given back.
  cash_paise bigint,
  -- Cash sales that staff typed, because Payments does not know them.
  sales_paise bigint CHECK (sales_paise >= 0),
  handed_paise bigint CHECK (handed_paise >= 0),
  paid_paise bigint CHECK (paid_paise >= 0),
  added_paise bigint CHECK (added_paise >= 0),
  safe_paise bigint CHECK (safe_paise >= 0),
  -- What should be in the drawer. Null when nobody knows the cash sales.
  expected_paise bigint,
  -- Why it differs. Given once, at the closing or later.
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  reason_by uuid,
  reason_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (closed_at >= opened_at),
  CHECK ((closed_at IS NULL) = (close_id IS NULL)),
  CHECK (CASE WHEN closed_at IS NULL
    THEN num_nonnulls(closed_by, day, counted_paise, cash_paise, sales_paise, handed_paise, paid_paise,
      added_paise, safe_paise, expected_paise, reason, reason_by, reason_at) = 0
    ELSE num_nulls(day, counted_paise, cash_paise, handed_paise, paid_paise, added_paise, safe_paise) = 0
  END),
  CHECK (expected_paise = opening_paise + cash_paise + coalesce(sales_paise, 0) + handed_paise
    - paid_paise + added_paise - safe_paise),
  CHECK (reason IS NULL OR expected_paise <> counted_paise)
);
CREATE UNIQUE INDEX dk_shifts_shifts_one_open ON dk_shifts_shifts (tenant_id, device_id)
  WHERE closed_at IS NULL;
CREATE INDEX dk_shifts_shifts_newest ON dk_shifts_shifts (tenant_id, opened_at DESC, id DESC);
CREATE INDEX dk_shifts_shifts_device ON dk_shifts_shifts (tenant_id, device_id, closed_at DESC);
CREATE INDEX dk_shifts_shifts_day ON dk_shifts_shifts (tenant_id, day) WHERE day IS NOT NULL;
SELECT app.protect('dk_shifts_shifts');
GRANT SELECT, INSERT, UPDATE ON dk_shifts_shifts TO flicker_app;

-- It is closed once, and a reason is given once. How it was opened never changes.
CREATE FUNCTION dk_shifts_only_close() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  later text[] := ARRAY['reason', 'reason_by', 'reason_at'];
BEGIN
  IF OLD.closed_at IS NULL THEN
    later := later || ARRAY['close_id', 'closed_by', 'closed_at', 'day', 'counted_paise', 'cash_paise',
      'sales_paise', 'handed_paise', 'paid_paise', 'added_paise', 'safe_paise', 'expected_paise'];
  ELSIF OLD.reason IS NOT NULL THEN
    later := ARRAY[]::text[];
  END IF;
  IF pg_catalog.to_jsonb(NEW) - later IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - later THEN
    RAISE EXCEPTION 'A closed shift cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_close BEFORE UPDATE ON dk_shifts_shifts
  FOR EACH ROW EXECUTE FUNCTION dk_shifts_only_close();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_shifts_shifts
  FOR EACH STATEMENT EXECUTE FUNCTION dk_shifts_no_change();

-- Cash that someone handed over at a counter.
CREATE TABLE dk_shifts_handovers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Whose drawer it went into.
  shift_id uuid NOT NULL,
  from_staff_id uuid NOT NULL,
  -- What they should have had. Below 0 when they gave back more than they took.
  expected_paise bigint NOT NULL,
  counted_paise bigint NOT NULL CHECK (counted_paise >= 0),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  undone_by uuid,
  undone_approved_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES dk_shifts_shifts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK (reason IS NOT NULL OR expected_paise = counted_paise)
);
CREATE INDEX dk_shifts_handovers_shift ON dk_shifts_handovers (tenant_id, shift_id);
CREATE INDEX dk_shifts_handovers_from ON dk_shifts_handovers (tenant_id, from_staff_id, at DESC);
SELECT app.protect('dk_shifts_handovers');
GRANT SELECT, INSERT, UPDATE (undone_at, undone_by, undone_approved_by) ON dk_shifts_handovers TO flicker_app;

-- Cash paid out of a drawer, brought to it, or put in the safe.
CREATE TABLE dk_shifts_moves (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  shift_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('paid', 'added', 'safe')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  at timestamptz NOT NULL,
  day date NOT NULL,
  made_offline boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  undone_by uuid,
  undone_approved_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES dk_shifts_shifts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_shifts_moves_shift ON dk_shifts_moves (tenant_id, shift_id);
CREATE INDEX dk_shifts_moves_day ON dk_shifts_moves (tenant_id, day);
SELECT app.protect('dk_shifts_moves');
GRANT SELECT, INSERT, UPDATE (undone_at, undone_by, undone_approved_by) ON dk_shifts_moves TO flicker_app;

-- Taken back once, and nothing else about it changes.
CREATE FUNCTION dk_shifts_only_undo() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  later CONSTANT text[] := ARRAY['undone_at', 'undone_by', 'undone_approved_by'];
BEGIN
  IF OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL
    OR pg_catalog.to_jsonb(NEW) - later IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - later THEN
    RAISE EXCEPTION 'Cash records can only be taken back, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_undo BEFORE UPDATE ON dk_shifts_handovers
  FOR EACH ROW EXECUTE FUNCTION dk_shifts_only_undo();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_shifts_handovers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_shifts_no_change();
CREATE TRIGGER only_undo BEFORE UPDATE ON dk_shifts_moves
  FOR EACH ROW EXECUTE FUNCTION dk_shifts_only_undo();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_shifts_moves
  FOR EACH STATEMENT EXECUTE FUNCTION dk_shifts_no_change();

-- Each time that guests' cash moved, copied once from Payments, and where that cash is: in the drawer of
-- a shift, handed over, or (neither) still with the person who took it. One that is heard of after that
-- shift was closed joins it all the same, and what the shift was closed with stays as it was.
CREATE TABLE dk_shifts_cash (
  tenant_id uuid NOT NULL,
  -- Of the payment, of its reversal, or of the money given back.
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('taken', 'reversed', 'returned')),
  staff_id uuid,
  device_id uuid,
  -- What it does to the place where it is: more or less cash.
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0),
  -- When it moved. For one that was taken back, when that payment was taken.
  at timestamptz NOT NULL,
  shift_id uuid,
  handover_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (shift_id IS NULL OR handover_id IS NULL)
);
CREATE INDEX dk_shifts_cash_held ON dk_shifts_cash (tenant_id, staff_id)
  WHERE shift_id IS NULL AND handover_id IS NULL;
CREATE INDEX dk_shifts_cash_shift ON dk_shifts_cash (tenant_id, shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX dk_shifts_cash_handover ON dk_shifts_cash (tenant_id, handover_id)
  WHERE handover_id IS NOT NULL;
SELECT app.protect('dk_shifts_cash');
GRANT SELECT, INSERT, UPDATE (shift_id, handover_id) ON dk_shifts_cash TO flicker_app;

-- Once it is in a drawer it stays there.
CREATE FUNCTION dk_shifts_same_cash() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  later CONSTANT text[] := ARRAY['shift_id', 'handover_id'];
BEGIN
  IF OLD.shift_id IS NOT NULL
    OR pg_catalog.to_jsonb(NEW) - later IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - later THEN
    RAISE EXCEPTION 'Cash records cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER same_cash BEFORE UPDATE ON dk_shifts_cash
  FOR EACH ROW EXECUTE FUNCTION dk_shifts_same_cash();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_shifts_cash
  FOR EACH STATEMENT EXECUTE FUNCTION dk_shifts_no_change();

-- A span of time with a name, such as a dinner, to add up what was paid in it.
CREATE TABLE dk_shifts_events (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  from_at timestamptz NOT NULL,
  to_at timestamptz NOT NULL,
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (to_at > from_at)
);
CREATE INDEX dk_shifts_events_newest ON dk_shifts_events (tenant_id, from_at DESC, id DESC)
  WHERE removed_at IS NULL;
SELECT app.protect('dk_shifts_events');
GRANT SELECT, INSERT, UPDATE (removed_at) ON dk_shifts_events TO flicker_app;
