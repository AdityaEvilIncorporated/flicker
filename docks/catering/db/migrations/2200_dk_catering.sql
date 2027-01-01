-- Events from a quote to the last payment (T-134). How an event stands, and what is left to pay, are
-- worked out and never stored. Links are checked at the end of a transaction.

CREATE FUNCTION dk_catering_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'This part of a catering record cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- One party, wedding or office lunch. What was quoted for it is in its versions.
CREATE TABLE dk_catering_events (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the customer's page ends with: 80 random bits.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  -- { notes, cancelReason }: for staff only. Emptied when the customer is deleted.
  words text CHECK (length(words) BETWEEN 2 AND 8000),
  cancelled_at timestamptz,
  cancelled_by uuid,
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, code),
  CHECK (cancelled_by IS NULL OR cancelled_at IS NOT NULL),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_catering_events_customer ON dk_catering_events (tenant_id, customer_id);
SELECT app.protect('dk_catering_events');
SELECT app.forget_with_customer('dk_catering_events', 'words');
GRANT SELECT, INSERT ON dk_catering_events TO flicker_app;
GRANT UPDATE (words, cancelled_at, cancelled_by) ON dk_catering_events TO flicker_app;
CREATE FUNCTION dk_catering_keep_cancelled() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL
    AND (NEW.words IS NOT NULL OR (to_jsonb(NEW) - 'words') <> (to_jsonb(OLD) - 'words')) THEN
    RAISE EXCEPTION 'A cancelled event stays as it is' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_cancelled BEFORE UPDATE ON dk_catering_events
  FOR EACH ROW EXECUTE FUNCTION dk_catering_keep_cancelled();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, customer_id, code, staff_id, created_at OR DELETE OR TRUNCATE
  ON dk_catering_events
  FOR EACH STATEMENT EXECUTE FUNCTION dk_catering_no_change();

-- What is offered. It can be changed until it is sent. After that a change is a new version.
CREATE TABLE dk_catering_versions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  event_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  number integer NOT NULL CHECK (number BETWEEN 1 AND 1000),
  -- Goes up with each change before it is sent, so that two people do not undo each other's.
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- { title, place }. Emptied when the customer is deleted.
  about text CHECK (length(about) BETWEEN 2 AND 4000),
  -- The day and the time in India, in minutes after midnight.
  event_day date NOT NULL,
  event_minute integer NOT NULL CHECK (event_minute BETWEEN 0 AND 1439),
  guests integer NOT NULL CHECK (guests BETWEEN 1 AND 100000),
  -- A list of { name, note, count, unitPaise }. No count: one for every guest. No price: included.
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  terms text CHECK (length(btrim(terms)) BETWEEN 1 AND 4000),
  -- The last day on which the customer can agree.
  valid_until date NOT NULL,
  tax_class text NOT NULL CHECK (tax_class ~ '^(exempt|gst_[0-9]{1,2}(_incl)?)$'),
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise > 0),
  taxable_paise bigint NOT NULL CHECK (taxable_paise BETWEEN 0 AND subtotal_paise),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise = cgst_paise),
  round_off_paise bigint NOT NULL CHECK (round_off_paise BETWEEN -50 AND 50),
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  staff_id uuid,
  sent_at timestamptz,
  sent_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, event_id, number),
  UNIQUE (tenant_id, id, event_id),
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + round_off_paise),
  CHECK (sent_by IS NULL OR sent_at IS NOT NULL),
  FOREIGN KEY (tenant_id, event_id, customer_id)
    REFERENCES dk_catering_events (tenant_id, id, customer_id) DEFERRABLE INITIALLY DEFERRED
);
-- One that was not sent is changed, not followed by another.
CREATE UNIQUE INDEX dk_catering_versions_one_draft
  ON dk_catering_versions (tenant_id, event_id) WHERE sent_at IS NULL;
CREATE INDEX dk_catering_versions_day ON dk_catering_versions (tenant_id, event_day);
SELECT app.protect('dk_catering_versions');
SELECT app.forget_with_customer('dk_catering_versions', 'about');
GRANT SELECT, INSERT ON dk_catering_versions TO flicker_app;
GRANT UPDATE (revision, about, event_day, event_minute, guests, lines, terms, valid_until, tax_class,
  subtotal_paise, taxable_paise, cgst_paise, sgst_paise, round_off_paise, total_paise, staff_id,
  sent_at, sent_by) ON dk_catering_versions TO flicker_app;
CREATE FUNCTION dk_catering_keep_sent() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.sent_at IS NOT NULL
    AND (NEW.about IS NOT NULL OR (to_jsonb(NEW) - 'about') <> (to_jsonb(OLD) - 'about')) THEN
    RAISE EXCEPTION 'A quote that was sent stays as it is' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_sent BEFORE UPDATE ON dk_catering_versions
  FOR EACH ROW EXECUTE FUNCTION dk_catering_keep_sent();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, event_id, customer_id, number, created_at OR DELETE OR TRUNCATE
  ON dk_catering_versions
  FOR EACH STATEMENT EXECUTE FUNCTION dk_catering_no_change();

-- What the customer said on their page, and when.
CREATE TABLE dk_catering_answers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  event_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  version_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('agreed', 'change')),
  -- { name, text }, as typed. Emptied when the customer is deleted.
  said text CHECK (length(said) BETWEEN 2 AND 8000),
  answered_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id, customer_id)
    REFERENCES dk_catering_events (tenant_id, id, customer_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, version_id, event_id)
    REFERENCES dk_catering_versions (tenant_id, id, event_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_catering_answers_agreed_once
  ON dk_catering_answers (tenant_id, version_id) WHERE kind = 'agreed';
CREATE INDEX dk_catering_answers_event ON dk_catering_answers (tenant_id, event_id, answered_at);
SELECT app.protect('dk_catering_answers');
SELECT app.forget_with_customer('dk_catering_answers', 'said');
GRANT SELECT, INSERT ON dk_catering_answers TO flicker_app;
GRANT UPDATE (said) ON dk_catering_answers TO flicker_app;
CREATE FUNCTION dk_catering_only_forget() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.said IS NOT NULL THEN
    RAISE EXCEPTION 'What the customer said stays as it is' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_forget BEFORE UPDATE ON dk_catering_answers
  FOR EACH ROW EXECUTE FUNCTION dk_catering_only_forget();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, event_id, customer_id, version_id, kind, answered_at, created_at
    OR DELETE OR TRUNCATE
  ON dk_catering_answers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_catering_no_change();

-- Money that staff took or gave back. Flicker moves none of it. Rows are only ever added: a wrong one
-- is taken back by another.
CREATE TABLE dk_catering_payments (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment', 'refund', 'undo')),
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 100000000000),
  way text NOT NULL CHECK (way IN ('cash', 'upi', 'card', 'bank')),
  -- The day in India on which the money came or went. Not later than the day it was written down.
  day date NOT NULL,
  undoes_id uuid,
  reason text CHECK (reason IN ('wrong_amount', 'wrong_event', 'not_received', 'entered_twice')),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, event_id),
  UNIQUE (tenant_id, undoes_id),
  CHECK ((kind = 'undo') = (undoes_id IS NOT NULL)),
  CHECK ((kind = 'undo') = (reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, event_id) REFERENCES dk_catering_events (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, undoes_id, event_id)
    REFERENCES dk_catering_payments (tenant_id, id, event_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_catering_payments_event ON dk_catering_payments (tenant_id, event_id, created_at);
CREATE INDEX dk_catering_payments_cash
  ON dk_catering_payments (tenant_id, created_at, id) WHERE way = 'cash';
SELECT app.protect('dk_catering_payments');
GRANT SELECT, INSERT ON dk_catering_payments TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_catering_payments
  FOR EACH STATEMENT EXECUTE FUNCTION dk_catering_no_change();
