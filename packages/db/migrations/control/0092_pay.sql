-- Restaurants pay us through a payment service (T-099). The server asks the service what became of a
-- payment; a message from it is only a hint to ask. All of it is written by the jobs role, for one
-- restaurant at a time. `live` is false for everything made with test keys, which never mixes.

-- What the team switches on or off. One row.
CREATE TABLE pay_settings (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  card_autopay boolean NOT NULL DEFAULT true,
  upi_autopay boolean NOT NULL DEFAULT false,
  one_time boolean NOT NULL DEFAULT true,
  -- Off: nobody can be charged real money, whichever keys the server has.
  real_charges boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO pay_settings DEFAULT VALUES;
CREATE TRIGGER superadmin_only BEFORE INSERT OR UPDATE ON pay_settings
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();
GRANT SELECT ON pay_settings TO flicker_admin, flicker_jobs;
GRANT UPDATE (card_autopay, upi_autopay, one_time, real_charges, updated_at)
  ON pay_settings TO flicker_admin;

-- When the service last sent a message that was really from it.
CREATE TABLE pay_heard (
  live boolean PRIMARY KEY,
  last_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON pay_heard TO flicker_jobs;
GRANT SELECT ON pay_heard TO flicker_admin;

-- The restaurant's id at the service.
CREATE TABLE pay_customers (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  live boolean NOT NULL,
  customer_id text NOT NULL CHECK (customer_id ~ '^cust_[A-Za-z0-9]{6,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, live)
);

-- An owner's approval to be charged every month. Of the card only the last four digits and the
-- network are kept.
CREATE TABLE pay_approvals (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  live boolean NOT NULL,
  method text NOT NULL CHECK (method IN ('card', 'upi')),
  -- asked: the owner is at the payment page. ending: never charged again, and still to be deleted
  -- at the service.
  status text NOT NULL DEFAULT 'asked'
    CHECK (status IN ('asked', 'active', 'paused', 'ending', 'ended', 'failed')),
  max_paise bigint NOT NULL CHECK (max_paise BETWEEN 100 AND 1500000),
  -- Not unique: a card that is approved again can have the id it had.
  token_id text CHECK (token_id ~ '^token_[A-Za-z0-9]{6,40}$'),
  -- For the charge. The service refuses one without it.
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  last4 text CHECK (last4 ~ '^[0-9]{4}$'),
  network text CHECK (length(network) BETWEEN 1 AND 30),
  ended_by text CHECK (ended_by IN ('owner', 'bank', 'replaced')),
  check_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (status NOT IN ('active', 'paused', 'ending') OR token_id IS NOT NULL),
  CHECK ((status IN ('ending', 'ended')) = (ended_by IS NOT NULL))
);
CREATE UNIQUE INDEX pay_approvals_one ON pay_approvals (tenant_id, live)
  WHERE status IN ('active', 'paused');

-- One request for money. It has what it is for from the start, and that never changes.
CREATE TABLE pay_orders (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  live boolean NOT NULL,
  kind text NOT NULL CHECK (kind IN ('once', 'approval', 'monthly')),
  approval_id uuid,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 100 AND 10000000000),
  setup_paise bigint NOT NULL DEFAULT 0 CHECK (setup_paise BETWEEN 0 AND amount_paise),
  period_from date,
  period_to date,
  -- open: the owner can pay it. waiting: announced, charged at charge_at. charging: the charge was
  -- asked for, and what became of it is not known yet.
  status text NOT NULL CHECK (status IN ('open', 'waiting', 'charging', 'paid', 'failed', 'cancelled')),
  charge_at timestamptz,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 3),
  provider_id text CHECK (provider_id ~ '^order_[A-Za-z0-9]{6,40}$'),
  payment_id text CHECK (payment_id ~ '^pay_[A-Za-z0-9]{6,36}$'),
  paid_at timestamptz,
  -- False: it was paid already, or it only confirmed the card. The money goes back.
  counted boolean,
  -- A code of the service, never its words.
  failure text CHECK (failure ~ '^[a-z0-9_]{1,60}$'),
  -- The outcome the owner had an email about.
  told text,
  check_at timestamptz,
  checks integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider_id),
  UNIQUE (tenant_id, payment_id),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES pay_approvals (tenant_id, id),
  CHECK ((kind = 'once') = (approval_id IS NULL)),
  CHECK ((period_from IS NULL) = (period_to IS NULL)),
  CHECK (period_to >= period_from AND period_to - period_from <= 800),
  -- For days, for the setup, or, when an approval needs a payment and nothing is due, for neither.
  CHECK (period_from IS NOT NULL OR setup_paise = amount_paise
         OR (kind = 'approval' AND setup_paise = 0 AND amount_paise = 100)),
  CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  CHECK ((status = 'paid') = (counted IS NOT NULL)),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CHECK (kind <> 'monthly' OR charge_at IS NOT NULL)
);
-- One automatic charge at a time.
CREATE UNIQUE INDEX pay_orders_one_charge ON pay_orders (tenant_id, live)
  WHERE status IN ('waiting', 'charging');
CREATE INDEX pay_orders_check ON pay_orders (check_at) WHERE check_at IS NOT NULL;

CREATE TABLE pay_refunds (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise >= 100),
  -- setup: only the part for the setup, the days stay paid.
  part text NOT NULL CHECK (part IN ('all', 'setup')),
  -- Empty: the payment that only confirmed a card goes back by itself.
  asked_by uuid REFERENCES admin_members (user_id),
  note text CHECK (length(btrim(note)) BETWEEN 5 AND 500),
  status text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'sent', 'done', 'failed')),
  provider_id text CHECK (provider_id ~ '^rfnd_[A-Za-z0-9]{6,40}$'),
  check_at timestamptz DEFAULT now(),
  checks integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES pay_orders (tenant_id, id),
  CHECK ((asked_by IS NULL) = (note IS NULL))
);
-- Money goes back once. After a refund that failed it can be asked for again.
CREATE UNIQUE INDEX pay_refunds_once ON pay_refunds (tenant_id, order_id) WHERE status <> 'failed';

-- What an order is for stays, and a payment that arrived is never taken back.
CREATE FUNCTION app.check_pay_order() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.tenant_id, NEW.id, NEW.live, NEW.kind, NEW.approval_id, NEW.amount_paise, NEW.setup_paise,
      NEW.period_from, NEW.period_to, NEW.attempt, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.live, OLD.kind, OLD.approval_id, OLD.amount_paise, OLD.setup_paise,
      OLD.period_from, OLD.period_to, OLD.attempt, OLD.created_at)
     OR (OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id)
     OR (OLD.status = 'paid' AND (NEW.status, NEW.payment_id, NEW.paid_at, NEW.counted)
           IS DISTINCT FROM (OLD.status, OLD.payment_id, OLD.paid_at, OLD.counted))
     OR (OLD.status IN ('failed', 'cancelled') AND NEW.status NOT IN (OLD.status, 'paid')) THEN
    RAISE EXCEPTION 'An order only goes forward' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_pay_order BEFORE UPDATE ON pay_orders
  FOR EACH ROW EXECUTE FUNCTION app.check_pay_order();

-- Nothing new with live keys until a superadmin has switched real charges on, also if the API has a
-- mistake. What was begun before it was switched off again can still be finished.
CREATE FUNCTION app.check_real_charges() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.live AND NOT EXISTS (SELECT 1 FROM public.pay_settings s WHERE s.real_charges) THEN
    RAISE EXCEPTION 'Real charges are not switched on' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_real_charges BEFORE INSERT ON pay_orders
  FOR EACH ROW EXECUTE FUNCTION app.check_real_charges();
CREATE TRIGGER check_real_charges BEFORE INSERT ON pay_approvals
  FOR EACH ROW EXECUTE FUNCTION app.check_real_charges();

ALTER TABLE pay_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE pay_customers FORCE ROW LEVEL SECURITY;
ALTER TABLE pay_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE pay_approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE pay_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE pay_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE pay_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE pay_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON pay_customers
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY tenant_rows ON pay_approvals
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY tenant_rows ON pay_orders
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY tenant_rows ON pay_refunds
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
-- Whose order a message is about, and who has something to do. Only while no restaurant is chosen,
-- and only to read.
CREATE POLICY jobs_find ON pay_approvals FOR SELECT TO flicker_jobs
  USING ((SELECT app.tenant_id()) IS NULL);
CREATE POLICY jobs_find ON pay_orders FOR SELECT TO flicker_jobs
  USING ((SELECT app.tenant_id()) IS NULL);
CREATE POLICY jobs_find ON pay_refunds FOR SELECT TO flicker_jobs
  USING ((SELECT app.tenant_id()) IS NULL);
GRANT SELECT, INSERT ON pay_customers TO flicker_jobs;
GRANT SELECT, INSERT, UPDATE ON pay_approvals, pay_orders, pay_refunds TO flicker_jobs;

CREATE POLICY admin_reads ON pay_approvals FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_reads ON pay_orders FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_reads ON pay_refunds FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
-- The team asks for a refund. The job sends it.
CREATE POLICY admin_asks ON pay_refunds FOR INSERT TO flicker_admin
  WITH CHECK (asked_by = (SELECT app.user_id()) AND (SELECT app.may_record_payments())
              AND status = 'asked' AND provider_id IS NULL
              AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT ON pay_approvals, pay_orders, pay_refunds TO flicker_admin;
GRANT INSERT (tenant_id, id, order_id, amount_paise, part, asked_by, note)
  ON pay_refunds TO flicker_admin;

-- Who the restaurant is at the service, as given at signup.
GRANT SELECT (contact_name, contact_phone) ON signup_requests TO flicker_jobs;
