-- Punch cards (T-089). Stamps and rewards are only ever added. Taking one back, or using a reward, is
-- a row of its own that points to it. How full a card is, is counted from these rows and never stored.
-- Links are checked at the end of a transaction.

CREATE FUNCTION dk_punch_card_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Punch card records cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- What the restaurant offers. Each change adds a row, and the newest counts. A reward that somebody
-- has earned keeps the words and the last day it was earned with.
CREATE TABLE dk_punch_card_rules (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Off: no stamps and no birthday treats. Rewards that were earned can still be used.
  active boolean NOT NULL,
  stamps_needed integer NOT NULL CHECK (stamps_needed BETWEEN 2 AND 50),
  reward text NOT NULL CHECK (length(btrim(reward)) BETWEEN 1 AND 120),
  -- Empty: any amount gives a stamp.
  min_spend_paise bigint CHECK (min_spend_paise BETWEEN 1 AND 100000000),
  -- How many days after the day it was earned a reward can be used. Empty: for ever.
  reward_days integer CHECK (reward_days BETWEEN 1 AND 3650),
  -- Both empty: no birthday treat. The days count from the birthday itself.
  birthday_reward text CHECK (length(btrim(birthday_reward)) BETWEEN 1 AND 120),
  birthday_days integer CHECK (birthday_days BETWEEN 1 AND 31),
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(birthday_reward, birthday_days) IN (0, 2))
);
CREATE INDEX dk_punch_card_rules_newest ON dk_punch_card_rules (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_punch_card_rules');
GRANT SELECT, INSERT ON dk_punch_card_rules TO flicker_app;
GRANT SELECT ON dk_punch_card_rules TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_punch_card_rules
  FOR EACH STATEMENT EXECUTE FUNCTION dk_punch_card_no_change();

-- One card for each customer. Their name and number are in the base's record only.
CREATE TABLE dk_punch_card_cards (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the diner's card ends with: 80 random bits.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  -- Month and day, such as 02-29. The year is never asked for.
  birthday text CHECK (birthday ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_punch_card_cards_newest
  ON dk_punch_card_cards (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_punch_card_cards');
GRANT SELECT, INSERT ON dk_punch_card_cards TO flicker_app;
GRANT UPDATE (birthday) ON dk_punch_card_cards TO flicker_app;
GRANT SELECT ON dk_punch_card_cards TO flicker_jobs;
-- Deleting a customer empties the birthday, also after a restore. Their card then opens for nobody.
SELECT app.forget_with_customer('dk_punch_card_cards', 'birthday');
-- As for customers: an emptied text leaves its old copy in the file until a clean-up.
ALTER TABLE dk_punch_card_cards
  SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);

CREATE TABLE dk_punch_card_stamps (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  card_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What it was given for: an order, or the bill number that staff typed.
  order_id uuid,
  -- The visit of the party at the table that order was for. It gives one stamp, however many orders.
  sitting_id uuid,
  reference text CHECK (reference ~ '^[A-Z0-9][A-Z0-9 ./-]{0,29}$'),
  -- As typed by staff. With an order, its total then, or the whole meal's at a table.
  spent_paise bigint CHECK (spent_paise >= 0),
  -- The day in India.
  day date NOT NULL,
  -- An order, a meal at a table or a bill number gives one stamp. Once that was taken back it can give another, as turn 2, and so on.
  turn integer NOT NULL CHECK (turn >= 1),
  made_offline boolean NOT NULL,
  staff_id uuid,
  device_id uuid,
  given_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, card_id, id),
  CHECK (order_id IS NULL OR reference IS NULL),
  CHECK (sitting_id IS NULL OR order_id IS NOT NULL),
  FOREIGN KEY (tenant_id, card_id, customer_id)
    REFERENCES dk_punch_card_cards (tenant_id, id, customer_id) DEFERRABLE INITIALLY DEFERRED
);
-- Of two devices stamping for one order, one meal or one bill, the database lets one through.
CREATE UNIQUE INDEX dk_punch_card_stamps_order ON dk_punch_card_stamps (tenant_id, order_id, turn)
  WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX dk_punch_card_stamps_sitting ON dk_punch_card_stamps (tenant_id, sitting_id, turn)
  WHERE sitting_id IS NOT NULL;
CREATE UNIQUE INDEX dk_punch_card_stamps_reference
  ON dk_punch_card_stamps (tenant_id, day, reference, turn) WHERE reference IS NOT NULL;
CREATE INDEX dk_punch_card_stamps_card
  ON dk_punch_card_stamps (tenant_id, card_id, created_at DESC, id DESC);
SELECT app.protect('dk_punch_card_stamps');
GRANT SELECT, INSERT ON dk_punch_card_stamps TO flicker_app;
GRANT UPDATE (reference) ON dk_punch_card_stamps TO flicker_app;
GRANT SELECT ON dk_punch_card_stamps TO flicker_jobs;

-- A typed text may say something about the guest, so it goes when they are deleted, and only then.
SELECT app.forget_with_customer('dk_punch_card_stamps', 'reference');
CREATE INDEX dk_punch_card_stamps_customer ON dk_punch_card_stamps (tenant_id, customer_id);
ALTER TABLE dk_punch_card_stamps
  SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);
CREATE FUNCTION dk_punch_card_only_forget() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NEW.reference IS NULL AND to_jsonb(NEW) - 'reference' = to_jsonb(OLD) - 'reference'
     AND EXISTS (SELECT 1 FROM public.customers c WHERE c.tenant_id = OLD.tenant_id
                    AND c.id = OLD.customer_id AND c.deleted_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Punch card records cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER only_forget BEFORE UPDATE ON dk_punch_card_stamps
  FOR EACH ROW EXECUTE FUNCTION dk_punch_card_only_forget();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_punch_card_stamps
  FOR EACH STATEMENT EXECUTE FUNCTION dk_punch_card_no_change();

CREATE TABLE dk_punch_card_rewards (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  card_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('full_card', 'birthday')),
  -- As the rules said it then.
  words text NOT NULL CHECK (length(btrim(words)) BETWEEN 1 AND 120),
  -- How many stamps it cost. They no longer count on the card.
  stamps_used integer NOT NULL CHECK (stamps_used >= 0),
  -- Which stamps those were. If the reward is taken back by hand, they are gone with it.
  stamp_ids uuid[] NOT NULL DEFAULT '{}',
  -- The year of the birthday it is for.
  birthday_year integer CHECK (birthday_year BETWEEN 2000 AND 2999),
  -- The last day in India it can be used. Empty: for ever.
  last_day date,
  -- Whoever gave the last stamp, or the treat.
  staff_id uuid,
  device_id uuid,
  earned_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, card_id, id),
  -- Once a year.
  UNIQUE (tenant_id, card_id, birthday_year),
  CHECK ((kind = 'full_card') = (stamps_used > 0)),
  CHECK (cardinality(stamp_ids) = stamps_used),
  CHECK ((kind = 'birthday') = (birthday_year IS NOT NULL)),
  FOREIGN KEY (tenant_id, card_id) REFERENCES dk_punch_card_cards (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_punch_card_rewards_card
  ON dk_punch_card_rewards (tenant_id, card_id, created_at DESC, id DESC);
CREATE INDEX dk_punch_card_rewards_newest
  ON dk_punch_card_rewards (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_punch_card_rewards');
GRANT SELECT, INSERT ON dk_punch_card_rewards TO flicker_app;
GRANT SELECT ON dk_punch_card_rewards TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_punch_card_rewards
  FOR EACH STATEMENT EXECUTE FUNCTION dk_punch_card_no_change();

-- A reward is used once, whatever two devices try.
CREATE TABLE dk_punch_card_uses (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  card_id uuid NOT NULL,
  reward_id uuid NOT NULL,
  -- How it was made sure that the card is theirs. For now staff say so, and staff_id says who.
  confirmed_by text NOT NULL CHECK (confirmed_by IN ('staff')),
  staff_id uuid,
  device_id uuid,
  used_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reward_id),
  FOREIGN KEY (tenant_id, card_id, reward_id)
    REFERENCES dk_punch_card_rewards (tenant_id, card_id, id) DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_punch_card_uses');
GRANT SELECT, INSERT ON dk_punch_card_uses TO flicker_app;
GRANT SELECT ON dk_punch_card_uses TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_punch_card_uses
  FOR EACH STATEMENT EXECUTE FUNCTION dk_punch_card_no_change();

-- A stamp or a reward that no longer counts.
CREATE TABLE dk_punch_card_taken_back (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  card_id uuid NOT NULL,
  stamp_id uuid,
  reward_id uuid,
  reason text NOT NULL
    CHECK (reason IN ('wrong_card', 'given_twice', 'order_cancelled', 'misuse', 'mistake')),
  -- The stamps that count on the card again, because the reward went only with one of them.
  stamps_back integer NOT NULL DEFAULT 0 CHECK (stamps_back >= 0),
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  taken_back_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, stamp_id),
  UNIQUE (tenant_id, reward_id),
  CHECK (num_nulls(stamp_id, reward_id) = 1),
  CHECK (stamps_back = 0 OR reward_id IS NOT NULL),
  FOREIGN KEY (tenant_id, card_id, stamp_id)
    REFERENCES dk_punch_card_stamps (tenant_id, card_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, card_id, reward_id)
    REFERENCES dk_punch_card_rewards (tenant_id, card_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_punch_card_taken_back_card ON dk_punch_card_taken_back (tenant_id, card_id);
SELECT app.protect('dk_punch_card_taken_back');
GRANT SELECT, INSERT ON dk_punch_card_taken_back TO flicker_app;
GRANT SELECT ON dk_punch_card_taken_back TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_punch_card_taken_back
  FOR EACH STATEMENT EXECUTE FUNCTION dk_punch_card_no_change();
