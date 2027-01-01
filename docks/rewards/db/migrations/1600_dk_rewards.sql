-- Points and offers (T-121). Rows are only ever added, but for the code of a guest's page. What a guest
-- has is the sum of the moves, and is never stored. Links are checked at the end of a transaction.

CREATE FUNCTION dk_rewards_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Rewards records cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- How points are earned and used. Each change adds a row, and the newest counts. Points that somebody
-- has keep the last day they were earned with.
CREATE TABLE dk_rewards_point_rules (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Off: no new points. Points that were earned can still be used.
  active boolean NOT NULL,
  -- One point for each of these.
  earn_paise bigint NOT NULL CHECK (earn_paise BETWEEN 100 AND 10000000),
  -- What one point takes off a bill.
  point_paise bigint NOT NULL CHECK (point_paise BETWEEN 1 AND 100000),
  -- Fewer cannot be used.
  least_points integer NOT NULL CHECK (least_points BETWEEN 1 AND 1000000),
  -- Points pay at most this part of a bill.
  most_percent integer NOT NULL CHECK (most_percent BETWEEN 1 AND 100),
  ends text NOT NULL CHECK (ends IN ('never', 'months', 'date')),
  end_months integer CHECK (end_months BETWEEN 1 AND 60),
  -- Month and day, each year.
  end_date text CHECK (end_date ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' AND end_date <> '02-29'),
  -- A list of { name, fromPoints, percent }, the lowest first: who earned that many points in a year
  -- gets that percentage of the points.
  levels jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(levels) = 'array'),
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((ends = 'months') = (end_months IS NOT NULL)),
  CHECK ((ends = 'date') = (end_date IS NOT NULL))
);
CREATE INDEX dk_rewards_point_rules_newest
  ON dk_rewards_point_rules (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_rewards_point_rules');
GRANT SELECT, INSERT ON dk_rewards_point_rules TO flicker_app;
GRANT SELECT ON dk_rewards_point_rules TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_point_rules
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- One for each customer who was ever noted on a bill. Their name and number are in the base's record
-- only.
CREATE TABLE dk_rewards_members (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the guest's own page ends with: 80 random bits.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_members_newest ON dk_rewards_members (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_rewards_members');
GRANT SELECT, INSERT ON dk_rewards_members TO flicker_app;
GRANT SELECT ON dk_rewards_members TO flicker_jobs;
-- So that a row can be locked, and a guest can get a new address. Nothing else in it changes.
GRANT UPDATE (code) ON dk_rewards_members TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, customer_id, staff_id, device_id, created_at OR DELETE OR TRUNCATE
  ON dk_rewards_members
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- Whose bill it was. A bill and everything that corrects it is one visit, under the first bill's id.
CREATE TABLE dk_rewards_visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid NOT NULL,
  group_id uuid,
  -- Without Billing: a hash of the bill number that staff typed. The number itself is not kept.
  reference_mark text CHECK (reference_mark ~ '^[0-9a-f]{16}$'),
  -- Without Billing: what the guest paid, after the offer.
  spent_paise bigint CHECK (spent_paise BETWEEN 0 AND 1000000000),
  -- The day in India.
  day date NOT NULL,
  -- Once a visit has ended, the same bill can be noted for somebody else, as turn 2, and so on.
  turn integer NOT NULL CHECK (turn >= 1),
  staff_id uuid,
  device_id uuid,
  visited_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, member_id, id),
  CHECK (num_nulls(group_id, reference_mark) = 1),
  CHECK (num_nulls(group_id, spent_paise) = 1),
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_rewards_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_rewards_visits_group ON dk_rewards_visits (tenant_id, group_id, turn)
  WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX dk_rewards_visits_reference
  ON dk_rewards_visits (tenant_id, day, reference_mark, turn) WHERE reference_mark IS NOT NULL;
CREATE INDEX dk_rewards_visits_member
  ON dk_rewards_visits (tenant_id, member_id, created_at DESC, id DESC);
SELECT app.protect('dk_rewards_visits');
GRANT SELECT, INSERT ON dk_rewards_visits TO flicker_app;
GRANT SELECT ON dk_rewards_visits TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_visits
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- A visit that does not count: its bill was voided, or it was noted for the wrong guest.
CREATE TABLE dk_rewards_visit_ends (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('bill_void', 'wrong_guest', 'mistake', 'misuse')),
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  ended_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, visit_id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES dk_rewards_visits (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_rewards_visit_ends');
GRANT SELECT, INSERT ON dk_rewards_visit_ends TO flicker_app;
GRANT SELECT ON dk_rewards_visit_ends TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_visit_ends
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- The points of one visit, with the rules they were earned by.
CREATE TABLE dk_rewards_lots (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  earn_paise bigint NOT NULL CHECK (earn_paise > 0),
  -- 100, or more at a higher level.
  percent integer NOT NULL CHECK (percent BETWEEN 100 AND 1000),
  -- The last day in India they can be used. Empty: for ever.
  last_day date,
  earned_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, member_id, id),
  UNIQUE (tenant_id, visit_id),
  FOREIGN KEY (tenant_id, member_id, visit_id)
    REFERENCES dk_rewards_visits (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_lots_member ON dk_rewards_lots (tenant_id, member_id);
SELECT app.protect('dk_rewards_lots');
GRANT SELECT, INSERT ON dk_rewards_lots TO flicker_app;
GRANT SELECT ON dk_rewards_lots TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_lots
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- Something the restaurant offers, and the coupon code for it. What it is worth is in its terms.
CREATE TABLE dk_rewards_offers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('automatic', 'coupon', 'happy_hour')),
  -- What the guest says or shows, in capitals.
  code text CHECK (code ~ '^[A-Z0-9]{3,20}$'),
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK ((kind = 'coupon') = (code IS NOT NULL))
);
SELECT app.protect('dk_rewards_offers');
GRANT SELECT, INSERT ON dk_rewards_offers TO flicker_app;
GRANT SELECT ON dk_rewards_offers TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_offers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- Each change to an offer adds a row, and the newest counts.
CREATE TABLE dk_rewards_offer_terms (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  offer_id uuid NOT NULL,
  active boolean NOT NULL,
  -- Printed on the bill.
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  discount_kind text NOT NULL CHECK (discount_kind IN ('percent', 'amount')),
  -- Whole percent, or paise.
  discount_value bigint NOT NULL CHECK (discount_value >= 1),
  -- A percentage takes off at most this.
  most_paise bigint CHECK (most_paise BETWEEN 1 AND 1000000000),
  min_spend_paise bigint CHECK (min_spend_paise BETWEEN 1 AND 1000000000),
  -- Both days are in it. Empty: no end.
  first_day date,
  last_day date,
  -- How often, all guests together, and one guest. The second needs a guest.
  total_limit integer CHECK (total_limit BETWEEN 1 AND 1000000),
  guest_limit integer CHECK (guest_limit BETWEEN 1 AND 1000),
  -- Automatic: one for each so many visits. Needs a guest. Empty: for every bill.
  every_visits integer CHECK (every_visits BETWEEN 1 AND 100),
  -- Happy hour: bit 0 is Monday. Minutes after midnight in India, without the last one.
  days integer CHECK (days BETWEEN 1 AND 127),
  from_minute integer CHECK (from_minute BETWEEN 0 AND 1439),
  to_minute integer CHECK (to_minute BETWEEN 1 AND 1440),
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, offer_id, id),
  CHECK (discount_value <= CASE discount_kind WHEN 'percent' THEN 100 ELSE 1000000000 END),
  CHECK (most_paise IS NULL OR discount_kind = 'percent'),
  CHECK (first_day <= last_day),
  CHECK (num_nulls(days, from_minute, to_minute) IN (0, 3)),
  CHECK (from_minute < to_minute),
  FOREIGN KEY (tenant_id, offer_id) REFERENCES dk_rewards_offers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_offer_terms_newest
  ON dk_rewards_offer_terms (tenant_id, offer_id, created_at DESC, id DESC);
SELECT app.protect('dk_rewards_offer_terms');
GRANT SELECT, INSERT ON dk_rewards_offer_terms TO flicker_app;
GRANT SELECT ON dk_rewards_offer_terms TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_offer_terms
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- What staff chose for a bill that is not made yet. It holds nothing back: whether it still fits is
-- asked again when the bill is saved.
CREATE TABLE dk_rewards_picks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid,
  -- One of the two: an offer by its terms then, or points.
  offer_id uuid,
  terms_id uuid,
  points integer CHECK (points >= 1),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- What the food came to, and what Billing takes off it.
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 1),
  -- The orders it was chosen for, in order of their ids. It goes on no other ones: a happy hour was
  -- looked at for these. Empty for a bill that is typed in.
  order_ids uuid[] NOT NULL CHECK (array_position(order_ids, NULL) IS NULL),
  discount_kind text NOT NULL CHECK (discount_kind IN ('percent', 'amount')),
  discount_value bigint NOT NULL CHECK (discount_value >= 1),
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0 AND amount_paise <= subtotal_paise),
  staff_id uuid,
  device_id uuid,
  picked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(offer_id, points) = 1),
  CHECK (num_nulls(offer_id, terms_id) IN (0, 2)),
  CHECK (points IS NULL OR member_id IS NOT NULL),
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_rewards_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, offer_id, terms_id)
    REFERENCES dk_rewards_offer_terms (tenant_id, offer_id, id) DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_rewards_picks');
GRANT SELECT, INSERT ON dk_rewards_picks TO flicker_app;
GRANT SELECT ON dk_rewards_picks TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_picks
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- A pick that is on a bill. Its id is the pick's, so it is used once.
CREATE TABLE dk_rewards_uses (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid,
  offer_id uuid,
  -- The bill, and the first of those it corrects. Both empty for a bill number that staff typed.
  bill_id uuid,
  group_id uuid,
  visit_id uuid,
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  staff_id uuid,
  device_id uuid,
  used_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(bill_id, group_id) IN (0, 2)),
  CHECK (bill_id IS NOT NULL OR visit_id IS NOT NULL),
  CHECK ((member_id IS NULL) = (visit_id IS NULL)),
  FOREIGN KEY (tenant_id, id) REFERENCES dk_rewards_picks (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, member_id, visit_id)
    REFERENCES dk_rewards_visits (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, offer_id) REFERENCES dk_rewards_offers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
-- One offer for a bill.
CREATE UNIQUE INDEX dk_rewards_uses_bill ON dk_rewards_uses (tenant_id, bill_id)
  WHERE bill_id IS NOT NULL;
CREATE INDEX dk_rewards_uses_group ON dk_rewards_uses (tenant_id, group_id);
CREATE INDEX dk_rewards_uses_visit ON dk_rewards_uses (tenant_id, visit_id);
CREATE INDEX dk_rewards_uses_offer ON dk_rewards_uses (tenant_id, offer_id, member_id);
SELECT app.protect('dk_rewards_uses');
GRANT SELECT, INSERT ON dk_rewards_uses TO flicker_app;
GRANT SELECT ON dk_rewards_uses TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_uses
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- The bill was voided, corrected or given back whole, so the offer was not used after all.
CREATE TABLE dk_rewards_use_ends (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  use_id uuid NOT NULL,
  ended_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, use_id),
  FOREIGN KEY (tenant_id, use_id) REFERENCES dk_rewards_uses (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_rewards_use_ends');
GRANT SELECT, INSERT ON dk_rewards_use_ends TO flicker_app;
GRANT SELECT ON dk_rewards_use_ends TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_use_ends
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- Every point that came or went. A lot below zero is what the guest owes: points that were used and
-- then taken back. The next ones they earn make up for it (`settled`, one row for each side).
CREATE TABLE dk_rewards_moves (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  why text NOT NULL
    CHECK (why IN ('earned', 'taken_back', 'used', 'returned', 'settled')),
  points integer NOT NULL,
  -- The visit whose bill earned them, or changed.
  visit_id uuid,
  use_id uuid,
  moved_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (CASE why WHEN 'earned' THEN points > 0 WHEN 'returned' THEN points > 0
                  WHEN 'settled' THEN points <> 0 ELSE points < 0 END),
  CHECK ((why IN ('earned', 'taken_back')) = (visit_id IS NOT NULL)),
  CHECK ((why IN ('used', 'returned')) = (use_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, member_id, lot_id)
    REFERENCES dk_rewards_lots (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, visit_id) REFERENCES dk_rewards_visits (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, use_id) REFERENCES dk_rewards_uses (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_moves_member ON dk_rewards_moves (tenant_id, member_id);
CREATE INDEX dk_rewards_moves_lot ON dk_rewards_moves (tenant_id, lot_id);
CREATE INDEX dk_rewards_moves_visit ON dk_rewards_moves (tenant_id, visit_id);
CREATE INDEX dk_rewards_moves_use ON dk_rewards_moves (tenant_id, use_id);
SELECT app.protect('dk_rewards_moves');
GRANT SELECT, INSERT ON dk_rewards_moves TO flicker_app;
GRANT SELECT ON dk_rewards_moves TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_moves
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();
