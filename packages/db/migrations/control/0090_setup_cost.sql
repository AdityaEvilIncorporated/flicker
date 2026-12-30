-- A setup cost: agreed to once and charged once (T-098).

-- What new restaurants are asked for. One row or none. Copied into a restaurant's own, never linked.
CREATE TABLE setup_list (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 100000000),
  -- The lowest an admin who may change prices can give.
  floor_paise bigint NOT NULL CHECK (floor_paise BETWEEN 0 AND 100000000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (floor_paise <= price_paise)
);
GRANT SELECT, INSERT, UPDATE (price_paise, floor_paise, updated_at) ON setup_list TO flicker_admin;
CREATE TRIGGER superadmin_only BEFORE INSERT OR UPDATE ON setup_list
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();

-- Each restaurant's own, like its prices: a change adds a row, and the newest counts. None: nothing
-- was ever asked for, as for every restaurant from before this.
CREATE TABLE tenant_setup_prices (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 100000000),
  set_by uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX tenant_setup_prices_newest ON tenant_setup_prices (tenant_id, created_at DESC);
CREATE TRIGGER stamp BEFORE INSERT ON tenant_setup_prices
  FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_setup_prices
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

ALTER TABLE tenant_setup_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_setup_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_reads ON tenant_setup_prices FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_adds ON tenant_setup_prices FOR INSERT TO flicker_admin
  WITH CHECK (set_by = (SELECT app.user_id()) AND (SELECT app.is_admin())
              AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT, INSERT ON tenant_setup_prices TO flicker_admin;
-- The owner, by their own email sign-in, and the job that works out what is due. Neither sees who
-- set it.
GRANT SELECT (tenant_id, id, price_paise, created_at) ON tenant_setup_prices
  TO flicker_auth, flicker_jobs;
CREATE POLICY auth_reads_own ON tenant_setup_prices FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
CREATE POLICY jobs_reads ON tenant_setup_prices FOR SELECT TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()));

-- The setup cost that a yes is to. Empty and 0 in every yes from before this, which stays as it is.
ALTER TABLE tenant_agreements
  ADD COLUMN setup_id uuid,
  ADD COLUMN setup_paise bigint NOT NULL DEFAULT 0 CHECK (setup_paise >= 0),
  ADD FOREIGN KEY (tenant_id, setup_id) REFERENCES tenant_setup_prices (tenant_id, id);
GRANT SELECT (setup_id) ON tenant_agreements TO flicker_jobs;

-- Beside the check of the features and the price: the yes is to the setup cost that stands there now.
CREATE FUNCTION app.check_agreed_setup() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  newest record;
BEGIN
  SELECT s.id, s.price_paise INTO newest FROM public.tenant_setup_prices s
   WHERE s.tenant_id = NEW.tenant_id ORDER BY s.created_at DESC, s.id DESC LIMIT 1;
  IF NEW.setup_id IS DISTINCT FROM newest.id
     OR NEW.setup_paise IS DISTINCT FROM coalesce(newest.price_paise, 0) THEN
    RAISE EXCEPTION 'The offer has changed' USING ERRCODE = 'serialization_failure';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_agreed_setup BEFORE INSERT ON tenant_agreements
  FOR EACH ROW EXECUTE FUNCTION app.check_agreed_setup();
