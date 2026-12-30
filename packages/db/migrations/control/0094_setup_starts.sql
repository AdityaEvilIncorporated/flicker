-- When our team began a restaurant's setup (T-100). From then on its cost is given back only if we
-- cannot finish it, so the day stays as it was written, and the owner was told by email.
CREATE TABLE tenant_setup_starts (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  started_by uuid NOT NULL REFERENCES admin_members (user_id),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_setup_starts
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

ALTER TABLE tenant_setup_starts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_setup_starts FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_reads ON tenant_setup_starts FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_adds ON tenant_setup_starts FOR INSERT TO flicker_admin
  WITH CHECK (started_by = (SELECT app.user_id()) AND (SELECT app.is_admin())
              AND tenant_id IN (SELECT t.id FROM tenants t));
-- The day is the database's.
GRANT SELECT, INSERT (tenant_id, started_by) ON tenant_setup_starts TO flicker_admin;
