-- Control database: restaurants and who may enter them. Runs as flicker_owner, never as a superuser.
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO flicker_app, flicker_auth, flicker_jobs', current_database());
  EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database());
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT USAGE ON SCHEMA public, app TO flicker_app, flicker_auth, flicker_jobs;

-- Set for one transaction by packages/db. Empty means no restaurant, which matches no row.
CREATE FUNCTION app.tenant_id() RETURNS uuid LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.tenant_id', true), '')::uuid;
CREATE FUNCTION app.user_id() RETURNS uuid LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.user_id', true), '')::uuid;
GRANT EXECUTE ON FUNCTION app.tenant_id() TO flicker_app;
GRANT EXECUTE ON FUNCTION app.user_id() TO flicker_auth;
