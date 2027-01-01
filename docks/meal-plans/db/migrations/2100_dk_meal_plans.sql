-- Meal plans (T-133): meals that guests paid for ahead and use one by one.
-- Only a plan on offer can be changed. What was sold, used, paused, given back or ended is only ever
-- added to. How many meals are left and which day is the last are counted from these rows, never stored.
-- Links are checked at the end of a transaction.

CREATE FUNCTION dk_meal_plans_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Meal plan records cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE FUNCTION dk_meal_plans_times(times text[]) RETURNS boolean LANGUAGE sql IMMUTABLE
  SET search_path = '' AS $$
  SELECT times <@ ARRAY['breakfast', 'lunch', 'dinner'] AND cardinality(times) BETWEEN 1 AND 3
$$;

-- What is on offer. A sold plan has its own copy, so a change here touches nobody who paid.
CREATE TABLE dk_meal_plans_plans (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  meals integer NOT NULL CHECK (meals BETWEEN 1 AND 400),
  times text[] NOT NULL CHECK (dk_meal_plans_times(times)),
  -- Good for so many days, the first included.
  days integer NOT NULL CHECK (days BETWEEN 1 AND 366),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 100 AND 100000000),
  -- Off: nobody new can have it.
  active boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_meal_plans_plans');
GRANT SELECT, INSERT, UPDATE (name, meals, times, days, price_paise, active)
  ON dk_meal_plans_plans TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_meal_plans_plans
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

-- One for each customer who ever had a plan. Name and number are in the base's record only.
CREATE TABLE dk_meal_plans_guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- What the address of the guest's page ends with: 80 random bits.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_meal_plans_guests_newest ON dk_meal_plans_guests (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_meal_plans_guests');
-- The right to change a row is only for locking it: the trigger refuses every change.
GRANT SELECT, INSERT, UPDATE (code) ON dk_meal_plans_guests TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_guests
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

-- A plan that a guest paid for, with its terms of that day. Flicker takes no money: staff say how it came.
CREATE TABLE dk_meal_plans_passes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  meals integer NOT NULL CHECK (meals BETWEEN 1 AND 400),
  times text[] NOT NULL CHECK (dk_meal_plans_times(times)),
  days integer NOT NULL CHECK (days BETWEEN 1 AND 366),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 100 AND 100000000),
  paid_how text NOT NULL CHECK (paid_how IN ('cash', 'upi', 'card', 'bank')),
  first_day date NOT NULL,
  -- Null when nobody signed in by PIN did it. The activity log then says who. So in every table here.
  staff_id uuid,
  device_id uuid,
  sold_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, guest_id, id),
  FOREIGN KEY (tenant_id, guest_id) REFERENCES dk_meal_plans_guests (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, plan_id) REFERENCES dk_meal_plans_plans (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_meal_plans_passes');
GRANT SELECT, INSERT ON dk_meal_plans_passes TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_passes
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

CREATE TABLE dk_meal_plans_meals (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guest_id uuid NOT NULL,
  pass_id uuid NOT NULL,
  -- The day in India.
  day date NOT NULL,
  time text NOT NULL CHECK (time IN ('breakfast', 'lunch', 'dinner')),
  -- The first, second and so on for this guest at this time of this day, also counting those taken back.
  turn integer NOT NULL CHECK (turn >= 1),
  -- Who agreed to one more, when it was not the first.
  approved_by uuid,
  staff_id uuid,
  device_id uuid,
  used_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- Of two devices at the same moment, the database lets one through.
  UNIQUE (tenant_id, guest_id, day, time, turn),
  FOREIGN KEY (tenant_id, guest_id, pass_id) REFERENCES dk_meal_plans_passes (tenant_id, guest_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_meal_plans_meals_pass ON dk_meal_plans_meals (tenant_id, pass_id);
CREATE INDEX dk_meal_plans_meals_day ON dk_meal_plans_meals (tenant_id, day);
SELECT app.protect('dk_meal_plans_meals');
GRANT SELECT, INSERT ON dk_meal_plans_meals TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_meals
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

-- A meal that was noted by mistake. It counts as left again.
CREATE TABLE dk_meal_plans_taken_back (
  tenant_id uuid NOT NULL,
  -- The meal's own id, so that it can be taken back once.
  id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('mistake', 'wrong_guest', 'not_eaten')),
  approved_by uuid,
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES dk_meal_plans_meals (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_meal_plans_taken_back');
GRANT SELECT, INSERT ON dk_meal_plans_taken_back TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_taken_back
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

CREATE TABLE dk_meal_plans_pauses (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  pass_id uuid NOT NULL,
  -- The first day that counts as paused: the day after, when a meal was had that day already.
  from_day date NOT NULL,
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, pass_id) REFERENCES dk_meal_plans_passes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_meal_plans_pauses_pass ON dk_meal_plans_pauses (tenant_id, pass_id);
SELECT app.protect('dk_meal_plans_pauses');
GRANT SELECT, INSERT ON dk_meal_plans_pauses TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_pauses
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

CREATE TABLE dk_meal_plans_resumes (
  tenant_id uuid NOT NULL,
  -- The pause's own id, so that it ends once.
  id uuid NOT NULL,
  -- The first day that counts again.
  day date NOT NULL,
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES dk_meal_plans_pauses (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_meal_plans_resumes');
GRANT SELECT, INSERT ON dk_meal_plans_resumes TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_resumes
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

-- A plan that ended before its time, and what the guest got back.
CREATE TABLE dk_meal_plans_ends (
  tenant_id uuid NOT NULL,
  -- The sold plan's own id, so that it ends once.
  id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('guest_asked', 'moved_away', 'sold_by_mistake', 'other')),
  refund_paise bigint NOT NULL CHECK (refund_paise BETWEEN 0 AND 100000000),
  refund_how text CHECK (refund_how IN ('cash', 'upi', 'card', 'bank')),
  approved_by uuid,
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((refund_how IS NOT NULL) = (refund_paise > 0)),
  FOREIGN KEY (tenant_id, id) REFERENCES dk_meal_plans_passes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_meal_plans_ends');
GRANT SELECT, INSERT ON dk_meal_plans_ends TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_ends
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();

-- Somebody opened WhatsApp with a reminder in it. Whether they pressed Send, nobody knows.
CREATE TABLE dk_meal_plans_reminders (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  pass_id uuid NOT NULL,
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, pass_id) REFERENCES dk_meal_plans_passes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_meal_plans_reminders_pass ON dk_meal_plans_reminders (tenant_id, pass_id);
SELECT app.protect('dk_meal_plans_reminders');
GRANT SELECT, INSERT ON dk_meal_plans_reminders TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_meal_plans_reminders
  FOR EACH STATEMENT EXECUTE FUNCTION dk_meal_plans_no_change();
