-- Platform-wide emergency stop switches. Only owners/admins update this table; app roles read only.
CREATE TABLE dock_controls (
  dock_id text PRIMARY KEY CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  emergency_stopped boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON dock_controls TO flicker_app, flicker_jobs;

-- Per-restaurant dock approval and on/off state. Approval and switch state stay separate:
-- flicker_app may toggle enabled only, never approved, and can never insert or delete rows.
CREATE TABLE tenant_docks (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  approved boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dock_id)
);
ALTER TABLE tenant_docks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_docks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON tenant_docks
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));

GRANT EXECUTE ON FUNCTION app.tenant_id() TO flicker_jobs;
GRANT SELECT ON tenant_docks TO flicker_app, flicker_jobs;
GRANT UPDATE (enabled, updated_at) ON tenant_docks TO flicker_app;
