-- Delivery (T-131): what leaves the restaurant, who carries it, and the cash that comes back.
-- Steps, handovers and payouts are only ever added.

CREATE FUNCTION dk_delivery_no_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Delivery records cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TABLE dk_delivery_deliveries (
  tenant_id uuid NOT NULL,
  -- The order's own id when it came from Orders.
  id uuid NOT NULL,
  order_id uuid,
  -- What staff call the order out as, such as "Delivery A-12".
  order_label text,
  -- An app, and the number it gave the order.
  app text CHECK (length(btrim(app)) BETWEEN 1 AND 40),
  app_number text CHECK (app_number ~ '^[^[:space:]]{1,40}$'),
  customer_id uuid,
  -- Emptied with the customer, so there is none without one. Name and number stay in the base.
  address text CHECK (length(btrim(address)) BETWEEN 1 AND 400),
  total_paise bigint NOT NULL CHECK (total_paise BETWEEN 0 AND 1000000000000),
  -- What to collect at the door. Null: nobody said, so it is the total.
  collect_paise bigint CHECK (collect_paise BETWEEN 0 AND 1000000000000),
  -- Orders says that it is paid: then there is nothing to collect.
  order_paid boolean NOT NULL DEFAULT false,
  -- Both follow the steps, by the trigger below.
  stage text NOT NULL DEFAULT 'new'
    CHECK (stage IN ('new', 'packed', 'sent', 'delivered', 'came_back', 'cancelled')),
  rider_staff_id uuid,
  -- The day in India on which it was taken.
  day date NOT NULL,
  taken_at timestamptz NOT NULL,
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((app IS NULL) = (app_number IS NULL)),
  CHECK (address IS NULL OR customer_id IS NOT NULL),
  CHECK (order_id IS NULL OR order_id = id)
);
CREATE UNIQUE INDEX dk_delivery_deliveries_number
  ON dk_delivery_deliveries (tenant_id, lower(app), app_number) WHERE app IS NOT NULL;
CREATE INDEX dk_delivery_deliveries_taken ON dk_delivery_deliveries (tenant_id, taken_at DESC, id DESC);
CREATE INDEX dk_delivery_deliveries_day ON dk_delivery_deliveries (tenant_id, day);
CREATE INDEX dk_delivery_deliveries_open ON dk_delivery_deliveries (tenant_id, taken_at)
  WHERE stage IN ('new', 'packed', 'sent', 'came_back');
CREATE INDEX dk_delivery_deliveries_customer ON dk_delivery_deliveries (tenant_id, customer_id)
  WHERE customer_id IS NOT NULL;
SELECT app.protect('dk_delivery_deliveries');
SELECT app.forget_with_customer('dk_delivery_deliveries', 'address');
GRANT SELECT, INSERT, UPDATE (app, app_number, customer_id, address, total_paise, collect_paise,
  order_paid, order_label, stage, rider_staff_id) ON dk_delivery_deliveries TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_delivery_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

CREATE TABLE dk_delivery_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  position integer NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  -- Choices and the note for the kitchen.
  details text CHECK (length(details) BETWEEN 1 AND 2000),
  unit text NOT NULL CHECK (unit IN ('piece', 'gram')),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  cancelled_at timestamptz,
  packed_at timestamptz,
  packed_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES dk_delivery_deliveries (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_delivery_lines_delivery ON dk_delivery_lines (tenant_id, delivery_id, position);
SELECT app.protect('dk_delivery_lines');
GRANT SELECT, INSERT, UPDATE (cancelled_at, packed_at, packed_by) ON dk_delivery_lines TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_delivery_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

CREATE TABLE dk_delivery_steps (
  tenant_id uuid NOT NULL,
  -- The id of the request, or of the record that a device made.
  id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  step text NOT NULL
    CHECK (step IN ('packed', 'sent', 'delivered', 'came_back', 'cancelled', 'reopened')),
  -- Who carries it. Null on a sent step: the app's own rider.
  rider_staff_id uuid,
  -- What the rider took at the door.
  cash_paise bigint CHECK (cash_paise BETWEEN 0 AND 1000000000000),
  -- One of a few fixed words, never free text.
  reason text CHECK (reason ~ '^[a-z_]{1,30}$'),
  -- The step that was a mistake. Its cash was never taken.
  undoes uuid,
  -- Null for an owner signed in by email, and for what an order did.
  by_staff_id uuid,
  device_id uuid,
  made_offline boolean NOT NULL,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES dk_delivery_deliveries (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((cash_paise IS NOT NULL) = (step = 'delivered')),
  CHECK ((reason IS NOT NULL) = (step IN ('came_back', 'cancelled'))),
  CHECK ((undoes IS NOT NULL) = (step = 'reopened')),
  CHECK (cash_paise IS NULL OR cash_paise = 0 OR rider_staff_id IS NOT NULL)
);
CREATE INDEX dk_delivery_steps_delivery ON dk_delivery_steps (tenant_id, delivery_id, created_at);
CREATE UNIQUE INDEX dk_delivery_steps_undone ON dk_delivery_steps (tenant_id, undoes)
  WHERE undoes IS NOT NULL;
CREATE INDEX dk_delivery_steps_cash ON dk_delivery_steps (tenant_id, rider_staff_id)
  WHERE cash_paise > 0;
SELECT app.protect('dk_delivery_steps');
GRANT SELECT, INSERT ON dk_delivery_steps TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_delivery_steps
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

CREATE FUNCTION dk_delivery_follow_step() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.dk_delivery_deliveries
    SET stage = CASE NEW.step WHEN 'reopened' THEN 'sent' ELSE NEW.step END,
        rider_staff_id = NEW.rider_staff_id
    WHERE tenant_id = NEW.tenant_id AND id = NEW.delivery_id;
  RETURN NULL;
END $$;
CREATE TRIGGER follow_step AFTER INSERT ON dk_delivery_steps
  FOR EACH ROW EXECUTE FUNCTION dk_delivery_follow_step();

-- A rider brings the cash in. Counted once: each step can be handed in only once, below.
CREATE TABLE dk_delivery_handovers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  from_staff_id uuid NOT NULL,
  expected_paise bigint NOT NULL CHECK (expected_paise > 0),
  counted_paise bigint NOT NULL CHECK (counted_paise BETWEEN 0 AND 1000000000000),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  by_staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((reason IS NOT NULL) = (counted_paise <> expected_paise))
);
CREATE INDEX dk_delivery_handovers_at ON dk_delivery_handovers (tenant_id, at DESC, id DESC);
SELECT app.protect('dk_delivery_handovers');
GRANT SELECT, INSERT ON dk_delivery_handovers TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_delivery_handovers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

CREATE TABLE dk_delivery_handed (
  tenant_id uuid NOT NULL,
  -- The step with the cash.
  id uuid NOT NULL,
  handover_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES dk_delivery_steps (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, handover_id) REFERENCES dk_delivery_handovers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_delivery_handed_handover ON dk_delivery_handed (tenant_id, handover_id);
SELECT app.protect('dk_delivery_handed');
GRANT SELECT, INSERT ON dk_delivery_handed TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_delivery_handed
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

-- What an app says it paid, from its file or typed. A wrong one is taken away and stays.
CREATE TABLE dk_delivery_payouts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  app text NOT NULL CHECK (length(btrim(app)) BETWEEN 1 AND 40),
  from_day date NOT NULL,
  to_day date NOT NULL,
  by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  removed_by uuid,
  PRIMARY KEY (tenant_id, id),
  CHECK (to_day >= from_day)
);
CREATE INDEX dk_delivery_payouts_day ON dk_delivery_payouts (tenant_id, to_day DESC, id);
SELECT app.protect('dk_delivery_payouts');
GRANT SELECT, INSERT, UPDATE (removed_at, removed_by) ON dk_delivery_payouts TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_delivery_payouts
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();

CREATE TABLE dk_delivery_payout_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  payout_id uuid NOT NULL,
  position integer NOT NULL,
  app_number text NOT NULL CHECK (app_number ~ '^[^[:space:]]{1,40}$'),
  -- What the app says the order was worth, and what it paid for it after its share.
  value_paise bigint NOT NULL CHECK (value_paise BETWEEN 0 AND 1000000000000),
  paid_paise bigint CHECK (paid_paise BETWEEN -1000000000000 AND 1000000000000),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, payout_id, app_number),
  FOREIGN KEY (tenant_id, payout_id) REFERENCES dk_delivery_payouts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_delivery_payout_lines');
GRANT SELECT, INSERT ON dk_delivery_payout_lines TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_delivery_payout_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_delivery_no_change();
