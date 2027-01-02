-- A gift for one guest (T-122), with a code of its own that works once. Follow-ups puts it in a
-- message. What it promises never changes, and whether it was used is in dk_rewards_uses.
CREATE TABLE dk_rewards_gifts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid NOT NULL,
  -- What the guest says or shows, in capitals.
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{6,20}$'),
  -- Printed on the bill.
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  discount_kind text NOT NULL CHECK (discount_kind IN ('percent', 'amount')),
  -- Whole percent, or paise.
  discount_value bigint NOT NULL CHECK (discount_value >= 1),
  -- A percentage takes off at most this.
  most_paise bigint CHECK (most_paise BETWEEN 1 AND 1000000000),
  min_spend_paise bigint CHECK (min_spend_paise BETWEEN 1 AND 1000000000),
  -- That day is in it.
  last_day date NOT NULL,
  -- Null when the server gave it.
  staff_id uuid,
  device_id uuid,
  given_at timestamptz NOT NULL,
  -- The guest was never told, so nobody can use it from then on.
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, member_id, id),
  UNIQUE (tenant_id, code),
  CHECK (discount_value <= CASE discount_kind WHEN 'percent' THEN 100 ELSE 1000000000 END),
  CHECK (most_paise IS NULL OR discount_kind = 'percent'),
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_rewards_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_gifts_open ON dk_rewards_gifts (tenant_id, member_id, last_day);
CREATE INDEX dk_rewards_gifts_last ON dk_rewards_gifts (tenant_id, last_day);
SELECT app.protect('dk_rewards_gifts');
GRANT SELECT, INSERT ON dk_rewards_gifts TO flicker_app;
GRANT SELECT ON dk_rewards_gifts TO flicker_jobs;
GRANT UPDATE (ended_at) ON dk_rewards_gifts TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, member_id, code, name, discount_kind, discount_value, most_paise,
    min_spend_paise, last_day, staff_id, device_id, given_at, created_at OR DELETE OR TRUNCATE
  ON dk_rewards_gifts
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();

-- What comes off a bill is an offer, points, or now a gift, which is always its own guest's.
ALTER TABLE dk_rewards_picks ADD COLUMN gift_id uuid,
  DROP CONSTRAINT dk_rewards_picks_check1,
  ADD CONSTRAINT dk_rewards_picks_one CHECK (num_nonnulls(offer_id, points, gift_id) = 1),
  ADD CONSTRAINT dk_rewards_picks_gift CHECK (gift_id IS NULL OR member_id IS NOT NULL),
  ADD FOREIGN KEY (tenant_id, member_id, gift_id)
    REFERENCES dk_rewards_gifts (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE dk_rewards_uses ADD COLUMN gift_id uuid,
  ADD CONSTRAINT dk_rewards_uses_gift
    CHECK (gift_id IS NULL OR (member_id IS NOT NULL AND offer_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, member_id, gift_id)
    REFERENCES dk_rewards_gifts (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX dk_rewards_uses_by_gift ON dk_rewards_uses (tenant_id, gift_id)
  WHERE gift_id IS NOT NULL;
