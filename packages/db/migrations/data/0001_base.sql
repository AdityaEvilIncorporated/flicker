-- Restaurant data. Every table here belongs to one restaurant. Runs as flicker_owner.
-- flicker_auth gets no access to this database at all.
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO flicker_app, flicker_jobs', current_database());
  EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database());
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT USAGE ON SCHEMA public, app TO flicker_app, flicker_jobs;

-- Set for one transaction by packages/db. Empty means no restaurant, which matches no row.
CREATE FUNCTION app.tenant_id() RETURNS uuid LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.tenant_id', true), '')::uuid;
GRANT EXECUTE ON FUNCTION app.tenant_id() TO flicker_app, flicker_jobs;

-- Call this once for every new table, right after creating it.
CREATE FUNCTION app.protect(target regclass) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format(
    'CREATE POLICY tenant_rows ON %s USING (tenant_id = (SELECT app.tenant_id())) '
    'WITH CHECK (tenant_id = (SELECT app.tenant_id()))', target);
END $$;
