-- The admin panel (T-015): the team that runs Flicker, what each may do, prices, signup requests
-- and the history. The API uses the role flicker_admin for it, which has no access to
-- flicker_data. app.user_id() is the signed-in team member, set for one transaction.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO flicker_admin', current_database());
END $$;
GRANT USAGE ON SCHEMA public, app TO flicker_admin;
-- The standard rule on tenant_docks asks for app.tenant_id(). It is never set for this role.
GRANT EXECUTE ON FUNCTION app.tenant_id(), app.user_id() TO flicker_admin;

ALTER TABLE tenants DROP CONSTRAINT tenants_status_check;
ALTER TABLE tenants ADD CONSTRAINT tenants_status_check
  CHECK (status IN ('pending', 'active', 'suspended', 'closed'));
ALTER TABLE tenants ADD COLUMN city text CHECK (length(btrim(city)) BETWEEN 1 AND 80);

CREATE TABLE admin_members (
  user_id uuid PRIMARY KEY REFERENCES auth_users (id),
  level text NOT NULL CHECK (level IN ('superadmin', 'admin')),
  active boolean NOT NULL DEFAULT true,
  -- The limits of an admin. A superadmin has none, whatever stands here.
  may_approve boolean NOT NULL DEFAULT false,
  may_change_prices boolean NOT NULL DEFAULT false,
  trial_days_max integer NOT NULL DEFAULT 0 CHECK (trial_days_max BETWEEN 0 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Which restaurants an admin looks after. A superadmin sees all.
CREATE TABLE admin_assignments (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  user_id uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX admin_assignments_user ON admin_assignments (user_id);

-- What an owner asked for at signup, and the answer. Signup (T-016) adds the rows.
CREATE TABLE signup_requests (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  state text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'question', 'approved', 'declined')),
  contact_name text NOT NULL CHECK (length(btrim(contact_name)) BETWEEN 1 AND 120),
  contact_email text NOT NULL CHECK (length(contact_email) BETWEEN 3 AND 320),
  contact_phone text CHECK (length(contact_phone) BETWEEN 5 AND 20),
  business_type text CHECK (length(btrim(business_type)) BETWEEN 1 AND 60),
  dock_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(dock_ids) <= 50),
  question text CHECK (length(question) <= 500),
  answer text CHECK (length(answer) <= 1000),
  -- Why it was declined, as the owner reads it.
  decline_reason text CHECK (length(decline_reason) <= 500),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The default for new restaurants. Copied into a restaurant's own sheet, never linked to it.
CREATE TABLE price_list (
  dock_id text PRIMARY KEY CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 100000000),
  -- The lowest price an admin who may change prices can give.
  floor_paise bigint NOT NULL CHECK (floor_paise BETWEEN 0 AND 100000000),
  -- Only live features are sold. A superadmin may give a beta one to a pilot.
  release text NOT NULL DEFAULT 'soon' CHECK (release IN ('soon', 'beta', 'live')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (floor_paise <= price_paise)
);

-- Each restaurant's own price sheet. A change adds a row, so every price keeps its date. The newest
-- row of a feature is the one that counts.
CREATE TABLE tenant_prices (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  kind text NOT NULL CHECK (kind IN ('paid', 'trial', 'free', 'removed')),
  -- A month. For a trial: the price after it, if the owner goes on.
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 0 AND 100000000),
  trial_ends_at timestamptz,
  set_by uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((kind = 'trial') = (trial_ends_at IS NOT NULL)),
  CHECK (kind IN ('paid', 'trial') OR price_paise = 0)
);
CREATE INDEX tenant_prices_newest ON tenant_prices (tenant_id, dock_id, created_at DESC);

-- After this moment the feature is read-only: past records can be seen, nothing new is saved, and the
-- restaurant cannot switch it on. The end of a trial, or the moment the feature was taken away.
ALTER TABLE tenant_docks ADD COLUMN trial_ends_at timestamptz;

-- Everything the team did. The id is the request's own id, so a repeated request finds its entry.
CREATE TABLE admin_log (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id uuid NOT NULL REFERENCES admin_members (user_id),
  restaurant_id uuid REFERENCES tenants (id),
  action text NOT NULL CHECK (action ~ '^[a-z]+\.[a-z_]{1,50}$'),
  -- The address the request went to, so that its id is not taken for something else. Empty for what
  -- was done on the server itself.
  path text CHECK (length(path) <= 300),
  details jsonb NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 8000),
  -- A reason or question someone typed.
  note text CHECK (length(note) <= 500)
);
CREATE INDEX admin_log_restaurant ON admin_log (restaurant_id, at DESC);
CREATE INDEX admin_log_newest ON admin_log (at DESC);

CREATE FUNCTION app.is_superadmin() RETURNS boolean LANGUAGE sql STABLE
  RETURN EXISTS (SELECT 1 FROM public.admin_members m
                  WHERE m.user_id = app.user_id() AND m.active AND m.level = 'superadmin');
CREATE FUNCTION app.is_admin() RETURNS boolean LANGUAGE sql STABLE
  RETURN EXISTS (SELECT 1 FROM public.admin_members m WHERE m.user_id = app.user_id() AND m.active);
CREATE FUNCTION app.may_approve() RETURNS boolean LANGUAGE sql STABLE
  RETURN EXISTS (SELECT 1 FROM public.admin_members m
                  WHERE m.user_id = app.user_id() AND m.active
                    AND (m.level = 'superadmin' OR m.may_approve));
GRANT EXECUTE ON FUNCTION app.is_superadmin(), app.is_admin(), app.may_approve() TO flicker_admin;

-- Who sees which restaurant. The tables below follow the rule on tenants.
ALTER TABLE admin_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE signup_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE admin_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_own ON admin_assignments TO flicker_admin
  USING ((SELECT app.is_superadmin()) OR (user_id = (SELECT app.user_id()) AND (SELECT app.is_admin())));
CREATE POLICY admin_requests ON signup_requests TO flicker_admin
  USING ((SELECT app.is_superadmin())
         OR (state IN ('new', 'question') AND (SELECT app.may_approve()))
         OR tenant_id IN (SELECT a.tenant_id FROM admin_assignments a
                           WHERE a.user_id = (SELECT app.user_id())));
CREATE POLICY admin_tenants ON tenants TO flicker_admin
  USING ((SELECT app.is_superadmin())
         OR id IN (SELECT a.tenant_id FROM admin_assignments a
                    WHERE a.user_id = (SELECT app.user_id()))
         OR id IN (SELECT r.tenant_id FROM signup_requests r WHERE r.state IN ('new', 'question')));
CREATE POLICY admin_docks ON tenant_docks TO flicker_admin
  USING (tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_prices ON tenant_prices TO flicker_admin
  USING (tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_reads ON admin_log FOR SELECT TO flicker_admin
  USING ((SELECT app.is_superadmin())
         OR (SELECT app.is_admin())
            AND (user_id = (SELECT app.user_id()) OR restaurant_id IN (SELECT t.id FROM tenants t)));
CREATE POLICY admin_adds ON admin_log FOR INSERT TO flicker_admin
  WITH CHECK (user_id = (SELECT app.user_id()) AND (SELECT app.is_admin())
              AND (restaurant_id IS NULL OR restaurant_id IN (SELECT t.id FROM tenants t)));

-- The team's sign-ins are the only ones this role sees. An owner's email address is not among them.
ALTER TABLE auth_users ENABLE ROW LEVEL SECURITY;
CREATE POLICY auth_all ON auth_users TO flicker_auth USING (true) WITH CHECK (true);
CREATE POLICY admin_team ON auth_users TO flicker_admin
  USING (account_kind = 'admin')
  WITH CHECK (account_kind = 'admin' AND (SELECT app.is_superadmin()));

GRANT SELECT ON tenants, tenant_docks, dock_controls, admin_members, admin_assignments,
  signup_requests, price_list, tenant_prices, admin_log TO flicker_admin;
GRANT UPDATE (status, updated_at) ON tenants TO flicker_admin;
GRANT INSERT, UPDATE (approved, enabled, trial_ends_at, updated_at) ON tenant_docks TO flicker_admin;
GRANT INSERT, UPDATE (emergency_stopped, updated_at) ON dock_controls TO flicker_admin;
GRANT INSERT, UPDATE (level, active, may_approve, may_change_prices, trial_days_max, updated_at)
  ON admin_members TO flicker_admin;
GRANT INSERT, DELETE ON admin_assignments TO flicker_admin;
GRANT UPDATE (state, question, answer, decline_reason, decided_at, updated_at)
  ON signup_requests TO flicker_admin;
GRANT INSERT, UPDATE (price_paise, floor_paise, release, updated_at) ON price_list TO flicker_admin;
GRANT INSERT ON tenant_prices, admin_log TO flicker_admin;
GRANT SELECT (id, email, name, account_kind, two_factor_enabled),
  INSERT (id, email, email_verified, name, account_kind) ON auth_users TO flicker_admin;

-- Team, default prices and emergency stops belong to a superadmin, also if the API has a mistake.
CREATE FUNCTION app.superadmin_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_admin' AND NOT app.is_superadmin() THEN
    RAISE EXCEPTION 'Only a superadmin may change this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER superadmin_only BEFORE INSERT OR UPDATE ON admin_members
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();
CREATE TRIGGER superadmin_only BEFORE INSERT OR UPDATE ON price_list
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();
CREATE TRIGGER superadmin_only BEFORE INSERT OR UPDATE ON dock_controls
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();

-- An admin opens or declines a restaurant that waits. Suspending one, or opening it again, is for a
-- superadmin.
CREATE FUNCTION app.check_status() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_admin' AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT app.is_superadmin()
     AND NOT (OLD.status = 'pending' AND NEW.status IN ('active', 'closed') AND app.may_approve()) THEN
    RAISE EXCEPTION 'Only a superadmin may change this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_status BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION app.check_status();

-- An admin takes on a restaurant only by dealing with its open request. The rest is assigned.
CREATE FUNCTION app.check_assignment() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_admin' AND NOT app.is_superadmin() THEN
    IF TG_OP = 'DELETE' OR NOT app.may_approve() OR NEW.user_id IS DISTINCT FROM app.user_id()
       OR NOT EXISTS (SELECT 1 FROM public.signup_requests r
                       WHERE r.tenant_id = NEW.tenant_id AND r.state IN ('new', 'question')) THEN
      RAISE EXCEPTION 'Only a superadmin may assign restaurants' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER check_assignment BEFORE INSERT OR DELETE ON admin_assignments
  FOR EACH ROW EXECUTE FUNCTION app.check_assignment();

-- One superadmin who can sign in, with an authenticator and recovery codes, must always be left.
-- The lock makes two removals at the same moment take turns.
CREATE FUNCTION app.keep_superadmin() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('admin team', 0));
  IF NOT EXISTS (SELECT 1 FROM public.admin_members m JOIN public.auth_users u ON u.id = m.user_id
                  WHERE m.level = 'superadmin' AND m.active AND u.two_factor_enabled) THEN
    RAISE EXCEPTION 'At least one superadmin must stay' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER keep_superadmin AFTER UPDATE ON admin_members
  FOR EACH ROW WHEN (OLD.level = 'superadmin' AND OLD.active
                     AND NOT (NEW.level = 'superadmin' AND NEW.active))
  EXECUTE FUNCTION app.keep_superadmin();

-- History and dated prices are only added to. This also stops the owner of the tables.
CREATE FUNCTION app.refuse_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'This record cannot be changed' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON admin_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_prices
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

-- Someone who leaves the team is switched off, so that the history keeps their name.
CREATE TRIGGER no_delete BEFORE DELETE OR TRUNCATE ON admin_members
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

CREATE FUNCTION app.stamp_now() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'admin_log' THEN
    NEW.at := clock_timestamp();
  ELSE
    NEW.created_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp BEFORE INSERT ON admin_log FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
CREATE TRIGGER stamp BEFORE INSERT ON tenant_prices FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
