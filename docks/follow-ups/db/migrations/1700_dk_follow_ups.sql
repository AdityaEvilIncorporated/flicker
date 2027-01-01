-- Messages to guests after a visit (T-122). Who is due is worked out when somebody looks, and never
-- stored. Whether a guest agreed is in the base's own record only. Links are checked at the end of a
-- transaction.

CREATE FUNCTION dk_follow_ups_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'This part of a follow-up cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- How and when messages go. Each change adds a row, and the newest counts.
CREATE TABLE dk_follow_ups_rules (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- `tap`: staff press Send in WhatsApp. `automatic`: the server sends, once WhatsApp is connected.
  way text NOT NULL CHECK (way IN ('tap', 'automatic')),
  -- To one guest in 30 days, all kinds together.
  most_messages integer NOT NULL CHECK (most_messages BETWEEN 1 AND 10),
  -- Minutes after midnight in India between which messages go. Never at night, whatever is chosen.
  from_minute integer NOT NULL CHECK (from_minute BETWEEN 480 AND 1260),
  to_minute integer NOT NULL CHECK (to_minute BETWEEN 480 AND 1260),
  -- Shown to every guest alike, whatever they answered.
  review_url text CHECK (length(review_url) <= 500 AND review_url ~ '^https://[^[:space:]]+$'),
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (from_minute < to_minute)
);
CREATE INDEX dk_follow_ups_rules_newest
  ON dk_follow_ups_rules (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_rules');
GRANT SELECT, INSERT ON dk_follow_ups_rules TO flicker_app;
GRANT SELECT ON dk_follow_ups_rules TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_follow_ups_rules
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- What is said, and when. Each change adds a row, and the newest of its kind counts.
CREATE TABLE dk_follow_ups_templates (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('thank_you', 'win_back', 'birthday')),
  active boolean NOT NULL,
  -- `{name}` and `{restaurant}` are filled in. The line with the way to stop is added to every message.
  words text NOT NULL CHECK (length(btrim(words)) BETWEEN 1 AND 600),
  -- Thank you: so many hours after the visit.
  after_hours integer CHECK (after_hours BETWEEN 0 AND 72),
  -- Win back: after so many days without a visit.
  after_days integer CHECK (after_days BETWEEN 14 AND 365),
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((kind = 'thank_you') = (after_hours IS NOT NULL)),
  CHECK ((kind = 'win_back') = (after_days IS NOT NULL))
);
CREATE INDEX dk_follow_ups_templates_newest
  ON dk_follow_ups_templates (tenant_id, kind, created_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_templates');
GRANT SELECT, INSERT ON dk_follow_ups_templates TO flicker_app;
GRANT SELECT ON dk_follow_ups_templates TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_follow_ups_templates
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- One for each customer this dock knows. Their name, number and consent are in the base's record only.
CREATE TABLE dk_follow_ups_guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the guest's own page ends with: 80 random bits.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  -- Month and day, such as 02-29. The year is never asked for.
  birthday text CHECK (birthday ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_guests_newest ON dk_follow_ups_guests (tenant_id, created_at DESC, id DESC);
CREATE INDEX dk_follow_ups_guests_birthday ON dk_follow_ups_guests (tenant_id, birthday)
  WHERE birthday IS NOT NULL;
SELECT app.protect('dk_follow_ups_guests');
SELECT app.forget_with_customer('dk_follow_ups_guests', 'birthday');
GRANT SELECT, INSERT ON dk_follow_ups_guests TO flicker_app;
GRANT SELECT ON dk_follow_ups_guests TO flicker_jobs;
GRANT UPDATE (birthday, code) ON dk_follow_ups_guests TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, customer_id, staff_id, device_id, created_at OR DELETE OR TRUNCATE
  ON dk_follow_ups_guests
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- That somebody was here. The id is that of the other dock's record, or of the request by staff.
CREATE TABLE dk_follow_ups_visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('rewards', 'punch_card', 'staff')),
  -- The day in India. Several visits on one day are followed up once.
  day date NOT NULL,
  visited_at timestamptz NOT NULL,
  -- It does not count after all: the bill was cancelled, or it was somebody else.
  ended_at timestamptz,
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, guest_id) REFERENCES dk_follow_ups_guests (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_visits_guest
  ON dk_follow_ups_visits (tenant_id, guest_id, visited_at DESC) WHERE ended_at IS NULL;
SELECT app.protect('dk_follow_ups_visits');
GRANT SELECT, INSERT ON dk_follow_ups_visits TO flicker_app;
GRANT SELECT ON dk_follow_ups_visits TO flicker_jobs;
GRANT UPDATE (ended_at) ON dk_follow_ups_visits TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, guest_id, source, day, visited_at, staff_id, device_id, created_at
    OR DELETE OR TRUNCATE
  ON dk_follow_ups_visits
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- A message that somebody began, or decided not to send. The text is not kept: it has the guest's name.
CREATE TABLE dk_follow_ups_messages (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('thank_you', 'win_back', 'birthday')),
  -- What it is about, so that it goes once: the day of the visit, or the year of the birthday.
  about text NOT NULL CHECK (about ~ '^[0-9]{4}(-[0-9]{2}-[0-9]{2})?$'),
  template_id uuid NOT NULL,
  way text NOT NULL CHECK (way IN ('tap', 'automatic')),
  -- `open`: opened in WhatsApp, or on its way, and nobody knows yet whether it went. It counts as
  -- sent until then. `cancelled`: it did not go, and may be tried again.
  state text NOT NULL CHECK (state IN ('open', 'sent', 'skipped', 'cancelled', 'failed')),
  -- A code of WhatsApp's for why it failed, or ours. Never its words.
  problem text CHECK (problem ~ '^[a-z0-9_]{1,40}$'),
  -- WhatsApp's id of an automatic message.
  provider_id text CHECK (length(provider_id) BETWEEN 1 AND 200),
  staff_id uuid,
  device_id uuid,
  -- When it was begun. Limits go by this.
  begun_at timestamptz NOT NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((state = 'open') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, guest_id) REFERENCES dk_follow_ups_guests (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, template_id) REFERENCES dk_follow_ups_templates (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
-- The same message never goes twice, whoever presses at the same time.
CREATE UNIQUE INDEX dk_follow_ups_messages_once
  ON dk_follow_ups_messages (tenant_id, guest_id, kind, about) WHERE state <> 'cancelled';
CREATE INDEX dk_follow_ups_messages_guest ON dk_follow_ups_messages (tenant_id, guest_id, begun_at DESC);
CREATE INDEX dk_follow_ups_messages_begun ON dk_follow_ups_messages (tenant_id, begun_at DESC);
SELECT app.protect('dk_follow_ups_messages');
GRANT SELECT, INSERT ON dk_follow_ups_messages TO flicker_app;
GRANT SELECT ON dk_follow_ups_messages TO flicker_jobs;
GRANT UPDATE (state, problem, provider_id, decided_at) ON dk_follow_ups_messages TO flicker_app;
CREATE FUNCTION dk_follow_ups_keep_decided() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.state <> 'open' THEN
    RAISE EXCEPTION 'What became of this message is known already'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_decided BEFORE UPDATE ON dk_follow_ups_messages
  FOR EACH ROW EXECUTE FUNCTION dk_follow_ups_keep_decided();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, guest_id, kind, about, template_id, way, staff_id, device_id,
    begun_at, created_at OR DELETE OR TRUNCATE
  ON dk_follow_ups_messages
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- What a guest told the restaurant, and nobody else. One answer a day.
CREATE TABLE dk_follow_ups_feedback (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- The last message before it, if that was not long ago.
  message_id uuid,
  day date NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  -- Emptied when the customer is deleted.
  comment text CHECK (length(btrim(comment)) BETWEEN 1 AND 1000),
  seen_at timestamptz,
  seen_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, guest_id, day),
  FOREIGN KEY (tenant_id, guest_id, customer_id)
    REFERENCES dk_follow_ups_guests (tenant_id, id, customer_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, message_id) REFERENCES dk_follow_ups_messages (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_feedback_newest
  ON dk_follow_ups_feedback (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_feedback');
SELECT app.forget_with_customer('dk_follow_ups_feedback', 'comment');
GRANT SELECT, INSERT ON dk_follow_ups_feedback TO flicker_app;
GRANT SELECT ON dk_follow_ups_feedback TO flicker_jobs;
GRANT UPDATE (comment, seen_at, seen_by) ON dk_follow_ups_feedback TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, guest_id, customer_id, message_id, day, rating, created_at
    OR DELETE OR TRUNCATE
  ON dk_follow_ups_feedback
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- That a guest stopped messages here, for the results. What counts is the base's own record.
CREATE TABLE dk_follow_ups_stops (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  -- The guest on their own page, or staff because the guest asked.
  by_whom text NOT NULL CHECK (by_whom IN ('guest', 'staff')),
  message_id uuid,
  staff_id uuid,
  device_id uuid,
  stopped_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, guest_id) REFERENCES dk_follow_ups_guests (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, message_id) REFERENCES dk_follow_ups_messages (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_stops_guest
  ON dk_follow_ups_stops (tenant_id, guest_id, created_at DESC, id DESC);
CREATE INDEX dk_follow_ups_stops_newest ON dk_follow_ups_stops (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_stops');
GRANT SELECT, INSERT ON dk_follow_ups_stops TO flicker_app;
GRANT SELECT ON dk_follow_ups_stops TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_follow_ups_stops
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();
