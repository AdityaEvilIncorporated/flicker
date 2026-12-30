-- Nothing is used before the owner's yes, and new texts are agreed to again (T-082).

-- Whether a restaurant still waits for its first yes: it has a price sheet and no agreement. Its
-- features count as not approved until then. No amount is among what this role may read.
GRANT SELECT (tenant_id) ON tenant_prices TO flicker_app;
CREATE POLICY tenant_reads ON tenant_prices FOR SELECT TO flicker_app
  USING (tenant_id = (SELECT app.tenant_id()));

-- A new version of a text says from which day the owners must have agreed to it, and what changed in
-- plain words. Neither: the first version, or only a correction of the spelling.
ALTER TABLE site_versions
  ADD COLUMN asks_from date,
  ADD COLUMN what_changed text CHECK (length(btrim(what_changed)) BETWEEN 1 AND 1000),
  ADD CHECK ((asks_from IS NULL) = (what_changed IS NULL)),
  ADD CHECK (asks_from IS NULL OR (page IN ('terms', 'privacy', 'refunds') AND number > 1));
GRANT SELECT (asks_from, what_changed) ON site_versions TO flicker_app, flicker_auth;
GRANT SELECT (page, number, asks_from, what_changed) ON site_versions TO flicker_jobs;

-- Owners get at least 30 days, also if the API has a mistake. India's days.
CREATE FUNCTION app.check_text_start() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.asks_from < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date + 30 THEN
    RAISE EXCEPTION 'New terms start 30 days ahead at the earliest' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_start BEFORE INSERT ON site_versions
  FOR EACH ROW EXECUTE FUNCTION app.check_text_start();

-- Which owner was sent an email about which version, so that each is sent once.
CREATE TABLE tenant_text_notices (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  page text NOT NULL,
  number integer NOT NULL,
  told_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, page, number)
);
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_text_notices
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();
ALTER TABLE tenant_text_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_text_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY jobs_rows ON tenant_text_notices TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));
GRANT SELECT, INSERT (tenant_id, page, number) ON tenant_text_notices TO flicker_jobs;
-- The job compares them with what the owner agreed to last.
GRANT SELECT (id, terms_version, privacy_version, refunds_version) ON tenant_agreements TO flicker_jobs;
