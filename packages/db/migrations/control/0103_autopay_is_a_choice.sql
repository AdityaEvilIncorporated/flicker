-- Autopay stays off until the payment service has taken one real monthly charge for us. Paying by hand
-- needs none of it. A superadmin switches it on under Ways to pay.
ALTER TABLE pay_settings ALTER COLUMN card_autopay SET DEFAULT false;
UPDATE pay_settings SET card_autopay = false, updated_at = now();

-- Which owner was sent an email that a trial ends, so that each is sent once. A longer trial has
-- another end, and so an email of its own.
CREATE TABLE tenant_trial_notices (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  dock_id text NOT NULL,
  ends_at timestamptz NOT NULL,
  told_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, dock_id, ends_at)
);
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_trial_notices
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();
ALTER TABLE tenant_trial_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_trial_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY jobs_rows ON tenant_trial_notices TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));
GRANT SELECT, INSERT (tenant_id, dock_id, ends_at) ON tenant_trial_notices TO flicker_jobs;
