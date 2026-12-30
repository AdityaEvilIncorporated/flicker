-- A feature that is taken away after a chosen day (T-077). The job does it, in the name of whoever
-- planned it. The feature works until then.
CREATE TABLE tenant_planned_removals (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  -- India's day. It still works on this one.
  last_day date NOT NULL,
  set_by uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dock_id)
);
ALTER TABLE tenant_planned_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_planned_removals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON tenant_planned_removals
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY admin_removals ON tenant_planned_removals TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t))
  WITH CHECK (tenant_id IN (SELECT t.id FROM tenants t) AND set_by = (SELECT app.user_id()));

GRANT SELECT (tenant_id, dock_id, last_day) ON tenant_planned_removals TO flicker_app;
GRANT SELECT, DELETE ON tenant_planned_removals TO flicker_jobs;
-- The owner's plan works out what is due, as with the prices (0082).
GRANT SELECT (tenant_id, dock_id, last_day) ON tenant_planned_removals TO flicker_auth;
CREATE POLICY auth_plan_reads ON tenant_planned_removals FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
GRANT SELECT, INSERT, DELETE ON tenant_planned_removals TO flicker_admin;

-- The job may take a feature away only where that was planned, and give nothing.
CREATE FUNCTION app.removal_due(tenant uuid, dock text) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = ''
  RETURN EXISTS (SELECT 1 FROM public.tenant_planned_removals r
                  WHERE r.tenant_id = tenant AND r.dock_id = dock
                    AND r.last_day < (now() AT TIME ZONE 'Asia/Kolkata')::date);
GRANT EXECUTE ON FUNCTION app.removal_due(uuid, text) TO flicker_jobs;

GRANT INSERT (tenant_id, id, dock_id, kind, price_paise, set_by) ON tenant_prices TO flicker_jobs;
CREATE POLICY jobs_removes ON tenant_prices FOR INSERT TO flicker_jobs
  WITH CHECK (tenant_id = (SELECT app.tenant_id()) AND kind = 'removed'
              AND EXISTS (SELECT 1 FROM tenant_planned_removals r
                           WHERE r.tenant_id = tenant_prices.tenant_id
                             AND r.dock_id = tenant_prices.dock_id
                             AND r.set_by = tenant_prices.set_by)
              AND app.removal_due(tenant_id, dock_id));

-- The price ends with the last day, also when the job comes later: no day after it is charged. Never
-- before a price that was agreed after that. Its name puts it behind the trigger `stamp`.
CREATE FUNCTION app.stamp_removal() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_jobs' THEN
    NEW.created_at := GREATEST(
      (SELECT (r.last_day + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
         FROM public.tenant_planned_removals r
        WHERE r.tenant_id = NEW.tenant_id AND r.dock_id = NEW.dock_id),
      (SELECT max(p.created_at) + interval '1 millisecond' FROM public.tenant_prices p
        WHERE p.tenant_id = NEW.tenant_id AND p.dock_id = NEW.dock_id));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp_removal BEFORE INSERT ON tenant_prices
  FOR EACH ROW EXECUTE FUNCTION app.stamp_removal();

GRANT UPDATE (trial_ends_at, updated_at) ON tenant_docks TO flicker_jobs;
CREATE FUNCTION app.check_removal() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- Two steps, because the other roles may not ask app.removal_due.
  IF current_user = 'flicker_jobs' THEN
    IF NOT app.removal_due(NEW.tenant_id, NEW.dock_id) THEN
      RAISE EXCEPTION 'No removal is due' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- A change to the same value is none. The check after a restore does that to every table.
CREATE TRIGGER check_removal BEFORE UPDATE ON tenant_docks
  FOR EACH ROW WHEN (OLD.trial_ends_at IS DISTINCT FROM NEW.trial_ends_at) EXECUTE FUNCTION app.check_removal();
