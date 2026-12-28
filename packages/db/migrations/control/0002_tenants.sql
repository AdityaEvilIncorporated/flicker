CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Which signed-in people may enter which restaurant. T-006 links user_id to the sign-in table.
CREATE TABLE tenant_members (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX tenant_members_user ON tenant_members (user_id);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_members FORCE ROW LEVEL SECURITY;

-- The app reads its own restaurant only.
GRANT SELECT ON tenants TO flicker_app;
CREATE POLICY app_own_tenant ON tenants FOR SELECT TO flicker_app
  USING (id = (SELECT app.tenant_id()));

-- Sign-in reads only the restaurants of the person signing in.
GRANT SELECT ON tenant_members TO flicker_auth;
CREATE POLICY auth_own_memberships ON tenant_members FOR SELECT TO flicker_auth
  USING (user_id = (SELECT app.user_id()));
GRANT SELECT (id, name, status) ON tenants TO flicker_auth;
CREATE POLICY auth_member_tenants ON tenants FOR SELECT TO flicker_auth
  USING (id IN (SELECT tenant_id FROM tenant_members WHERE user_id = (SELECT app.user_id())));

-- Background jobs learn which restaurants exist, not their names, then enter one at a time.
GRANT SELECT (id, status) ON tenants TO flicker_jobs;
CREATE POLICY jobs_list_tenants ON tenants FOR SELECT TO flicker_jobs USING (true);
