-- What a restaurant is legally called and registered as (T-080). Each change adds a row and the
-- newest one counts, so that a bill or an agreement can always say what was true on its day. They
-- are the restaurant's own words: nobody has checked that a number is genuine.
CREATE TABLE tenant_legal (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  -- The id of the request that saved it, so that one sent twice is saved once.
  id uuid NOT NULL,
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 200),
  address text NOT NULL CHECK (length(btrim(address)) BETWEEN 1 AND 400),
  -- Empty: the restaurant says it is not registered for GST.
  gstin text CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  fssai text NOT NULL CHECK (fssai ~ '^[1-9][0-9]{13}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX tenant_legal_newest ON tenant_legal (tenant_id, created_at DESC);
CREATE TRIGGER stamp BEFORE INSERT ON tenant_legal
  FOR EACH ROW EXECUTE FUNCTION app.stamp_now();

ALTER TABLE tenant_legal ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_legal FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON tenant_legal
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));

-- Nobody may change or delete a row, so none of these roles gets UPDATE or DELETE. The API lets only
-- the owner add one.
GRANT SELECT, INSERT ON tenant_legal TO flicker_app;

-- Signup: the person's own restaurant, and only while it waits. Afterwards they use the settings.
-- The standard rule above asks for app.tenant_id(). It is never set for this role.
GRANT EXECUTE ON FUNCTION app.tenant_id() TO flicker_auth;
GRANT SELECT, INSERT ON tenant_legal TO flicker_auth;
CREATE POLICY auth_reads_own ON tenant_legal FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
CREATE POLICY auth_adds_own ON tenant_legal FOR INSERT TO flicker_auth
  WITH CHECK (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                             WHERE m.user_id = (SELECT app.user_id()))
              AND EXISTS (SELECT 1 FROM tenants t
                           WHERE t.id = tenant_legal.tenant_id
                             AND t.status = 'pending'));

-- The admin panel reads those of the restaurants this team member sees.
GRANT SELECT ON tenant_legal TO flicker_admin;
CREATE POLICY admin_reads ON tenant_legal FOR SELECT TO flicker_admin
  USING (tenant_id IN (SELECT t.id FROM tenants t));
