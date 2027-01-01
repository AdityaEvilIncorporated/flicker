-- Scratch cards, streaks and bringing a friend (T-123). Rows are only ever added, but for the codes of a
-- guest. Links are checked at the end of a transaction.

CREATE FUNCTION dk_games_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Records of games cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- How a game is played. Each change adds a row, and the newest of its kind counts. A game that is begun
-- again has a new game_id, and with it a whole budget.
CREATE TABLE dk_games_terms (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  game_id uuid NOT NULL,
  -- The day in India on which this game_id began. Visits before it do not count.
  first_day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('scratch', 'streak', 'referral')),
  -- Off: nobody wins anything new. Prizes that were won can still be collected.
  active boolean NOT NULL,
  -- A list of { id, name, costPaise, chance, most, who }. See db/schema.ts.
  prizes jsonb NOT NULL CHECK (jsonb_typeof(prizes) = 'array' AND jsonb_array_length(prizes) >= 1),
  -- All prizes together cost at most this.
  budget_paise bigint NOT NULL CHECK (budget_paise BETWEEN 1 AND 1000000000),
  min_spend_paise bigint CHECK (min_spend_paise BETWEEN 1 AND 1000000000),
  -- The last day in India on which something can be won. Empty: until it is switched off.
  last_day date,
  -- A prize can be collected for so many days after the day it was won.
  prize_days integer NOT NULL CHECK (prize_days BETWEEN 1 AND 365),
  -- Streak: one visit in each of so many days, weeks or months in a row.
  every text CHECK (every IN ('day', 'week', 'month')),
  times integer CHECK (times BETWEEN 2 AND 60),
  -- Bring a friend: so many friends for each guest.
  most_friends integer CHECK (most_friends BETWEEN 1 AND 1000),
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, game_id, id),
  CHECK (num_nulls(every, times) = CASE kind WHEN 'streak' THEN 0 ELSE 2 END),
  CHECK ((kind = 'referral') = (most_friends IS NOT NULL))
);
CREATE INDEX dk_games_terms_newest ON dk_games_terms (tenant_id, kind, created_at DESC, id DESC);
SELECT app.protect('dk_games_terms');
GRANT SELECT, INSERT ON dk_games_terms TO flicker_app;
GRANT SELECT ON dk_games_terms TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_terms
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- One for each customer who ever played by name. Their name and number are in the base's record only.
CREATE TABLE dk_games_members (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the guest's own page ends with: 80 random bits. Whoever has it can collect.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  -- What the guest gives to friends. It opens nothing of theirs.
  invite_code text NOT NULL CHECK (invite_code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, invite_code),
  CHECK (code <> invite_code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_games_members_newest ON dk_games_members (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_games_members');
GRANT SELECT, INSERT ON dk_games_members TO flicker_app;
GRANT SELECT ON dk_games_members TO flicker_jobs;
-- So that a row can be locked, and a guest can get a new address. Nothing else in it changes.
GRANT UPDATE (code, invite_code) ON dk_games_members TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, customer_id, staff_id, device_id, created_at OR DELETE OR TRUNCATE
  ON dk_games_members
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A paid bill that was played for. A bill and everything that corrects it is one, under the first one's id.
CREATE TABLE dk_games_bills (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  group_id uuid,
  -- Without Billing: a hash of the bill number that staff typed. The number itself is not kept.
  reference_mark text CHECK (reference_mark ~ '^[0-9a-f]{16}$'),
  -- The day in India.
  day date NOT NULL,
  -- What was paid, when it was first played for.
  spent_paise bigint NOT NULL CHECK (spent_paise BETWEEN 1 AND 1000000000),
  staff_id uuid,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(group_id, reference_mark) = 1)
);
CREATE UNIQUE INDEX dk_games_bills_group ON dk_games_bills (tenant_id, group_id)
  WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX dk_games_bills_reference ON dk_games_bills (tenant_id, day, reference_mark)
  WHERE reference_mark IS NOT NULL;
SELECT app.protect('dk_games_bills');
GRANT SELECT, INSERT ON dk_games_bills TO flicker_app;
GRANT SELECT ON dk_games_bills TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_bills
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- Whose bill it was. It counts for their streak.
CREATE TABLE dk_games_visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  member_id uuid NOT NULL,
  -- Once a visit has ended, the same bill can be noted for somebody else, as turn 2, and so on.
  turn integer NOT NULL CHECK (turn >= 1),
  staff_id uuid,
  device_id uuid,
  visited_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id, turn),
  UNIQUE (tenant_id, member_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_games_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_games_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_games_visits');
GRANT SELECT, INSERT ON dk_games_visits TO flicker_app;
GRANT SELECT ON dk_games_visits TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_visits
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A visit that does not count: its bill was voided, or it was noted for the wrong guest.
CREATE TABLE dk_games_visit_ends (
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
  FOREIGN KEY (tenant_id, visit_id) REFERENCES dk_games_visits (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_games_visit_ends');
GRANT SELECT, INSERT ON dk_games_visit_ends TO flicker_app;
GRANT SELECT ON dk_games_visit_ends TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_visit_ends
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A scratch card: one for each bill. The server drew it when it was given out. A prize is in the wins.
CREATE TABLE dk_games_cards (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  terms_id uuid NOT NULL,
  -- What the address of the card ends with: 80 random bits. Whoever has it can collect.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  -- The number that came, for whoever checks the chances later.
  drawn integer NOT NULL CHECK (drawn BETWEEN 0 AND 999),
  staff_id uuid,
  device_id uuid,
  played_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_games_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, terms_id) REFERENCES dk_games_terms (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_games_cards_terms ON dk_games_cards (tenant_id, terms_id);
SELECT app.protect('dk_games_cards');
GRANT SELECT, INSERT ON dk_games_cards TO flicker_app;
GRANT SELECT ON dk_games_cards TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_cards
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A friend who came because of a guest, with the friend's first visit. It lasts as long as that visit.
CREATE TABLE dk_games_referrals (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  game_id uuid NOT NULL,
  member_id uuid NOT NULL,
  friend_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, visit_id),
  CHECK (member_id <> friend_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_games_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, friend_id, visit_id)
    REFERENCES dk_games_visits (tenant_id, member_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_games_referrals_member ON dk_games_referrals (tenant_id, member_id, game_id);
SELECT app.protect('dk_games_referrals');
GRANT SELECT, INSERT ON dk_games_referrals TO flicker_app;
GRANT SELECT ON dk_games_referrals TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_referrals
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A prize that somebody won, as it was named then.
CREATE TABLE dk_games_wins (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  game_id uuid NOT NULL,
  terms_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('scratch', 'streak', 'referral')),
  prize_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  cost_paise bigint NOT NULL CHECK (cost_paise BETWEEN 1 AND 1000000),
  -- Won by a card, or by a guest with the visit that brought it.
  card_id uuid,
  member_id uuid,
  visit_id uuid,
  -- Streak: the day of the visit that completed it. Visits up to then are used up.
  through_day date,
  -- The last day in India on which it can be collected.
  last_day date NOT NULL,
  won_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((kind = 'scratch') = (card_id IS NOT NULL)),
  CHECK (num_nulls(member_id, visit_id) = CASE kind WHEN 'scratch' THEN 2 ELSE 0 END),
  CHECK ((kind = 'streak') = (through_day IS NOT NULL)),
  FOREIGN KEY (tenant_id, game_id, terms_id)
    REFERENCES dk_games_terms (tenant_id, game_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, card_id) REFERENCES dk_games_cards (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_games_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, visit_id) REFERENCES dk_games_visits (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_games_wins_card ON dk_games_wins (tenant_id, card_id)
  WHERE card_id IS NOT NULL;
CREATE INDEX dk_games_wins_game ON dk_games_wins (tenant_id, game_id);
CREATE INDEX dk_games_wins_member ON dk_games_wins (tenant_id, member_id);
CREATE INDEX dk_games_wins_visit ON dk_games_wins (tenant_id, visit_id);
SELECT app.protect('dk_games_wins');
GRANT SELECT, INSERT ON dk_games_wins TO flicker_app;
GRANT SELECT ON dk_games_wins TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_wins
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();

-- A prize was handed over, or taken back before that. Only one of the two can happen, and once.
CREATE TABLE dk_games_win_ends (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  win_id uuid NOT NULL,
  why text NOT NULL CHECK (why IN ('given', 'bill_void', 'guest_removed')),
  staff_id uuid,
  device_id uuid,
  ended_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, win_id),
  FOREIGN KEY (tenant_id, win_id) REFERENCES dk_games_wins (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_games_win_ends');
GRANT SELECT, INSERT ON dk_games_win_ends TO flicker_app;
GRANT SELECT ON dk_games_win_ends TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_games_win_ends
  FOR EACH STATEMENT EXECUTE FUNCTION dk_games_no_change();
