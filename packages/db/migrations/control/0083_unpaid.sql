-- Unpaid restaurants become read-only by themselves (T-077).

-- One row for a restaurant that has something to pay, and none for the others. It never says how
-- much. The job keeps it, a recorded payment starts its count again.
CREATE TABLE tenant_dues (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  -- The first day that is not paid for.
  due_from date NOT NULL,
  -- The day the owner was told. Until then nothing counts down, so nobody is stopped by surprise.
  notice_on date,
  -- More days, given by a superadmin. This day is still included.
  extra_until date,
  -- The features that are paid for. Free ones and running trials go on.
  dock_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(dock_ids) <= 50),
  -- The day due, or told if that was later, and 7 whole days after it. India's days. The database
  -- works it out, so that no mistake in the API can make it sooner.
  read_only_from timestamptz GENERATED ALWAYS AS (
    CASE WHEN notice_on IS NULL THEN NULL
         ELSE ((GREATEST(due_from + 7, notice_on + 7, extra_until) + 1)::timestamp
               AT TIME ZONE 'Asia/Kolkata')
    END) STORED,
  -- The value of read_only_from that the owner was reminded of, was told has come, and that is in
  -- the activity log.
  reminded_for timestamptz,
  told_for timestamptz,
  logged_for timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tenant_dues ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_dues FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON tenant_dues
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY admin_dues ON tenant_dues TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));

GRANT SELECT ON tenant_dues TO flicker_app, flicker_jobs, flicker_admin;
GRANT INSERT (tenant_id, due_from, dock_ids), DELETE,
  UPDATE (due_from, notice_on, dock_ids, reminded_for, told_for, logged_for, updated_at)
  ON tenant_dues TO flicker_jobs;
GRANT UPDATE (notice_on, extra_until, dock_ids, updated_at) ON tenant_dues TO flicker_admin;

-- The team can only start the count again or make it longer. Never shorter.
CREATE FUNCTION app.check_dues() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_admin' THEN
    IF NEW.notice_on IS NOT NULL AND NEW.notice_on IS DISTINCT FROM OLD.notice_on THEN
      RAISE EXCEPTION 'Only a sent notice starts the count' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.extra_until IS DISTINCT FROM OLD.extra_until AND NOT app.is_superadmin() THEN
      RAISE EXCEPTION 'Only a superadmin may change this' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.extra_until IS NOT NULL
       AND (NEW.extra_until IS NULL OR NEW.extra_until < OLD.extra_until) THEN
      RAISE EXCEPTION 'Days that were given stay' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_dues BEFORE UPDATE ON tenant_dues
  FOR EACH ROW EXECUTE FUNCTION app.check_dues();

-- What the job needs to work out what is due, one restaurant at a time. Who set a price, a payment's
-- reference and the team's notes stay with the team.
GRANT SELECT (tenant_id, id, dock_id, kind, price_paise, created_at) ON tenant_prices TO flicker_jobs;
CREATE POLICY jobs_reads ON tenant_prices FOR SELECT TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()));
GRANT SELECT (tenant_id, id, amount_paise, period_from, period_to, corrects)
  ON tenant_payments TO flicker_jobs;
CREATE POLICY jobs_reads ON tenant_payments FOR SELECT TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()));
-- Where the notice goes: the address the owner signed up with.
GRANT SELECT (tenant_id, contact_email) ON signup_requests TO flicker_jobs;
CREATE POLICY jobs_reads ON signup_requests FOR SELECT TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()));
