-- What an owner said yes to (T-081): the features, the price and the versions of the texts. Only
-- added to. A new price is a new row.

-- The agreement names a row of legal details, so those rows stay as they were too. The details of a
-- closed restaurant that never agreed to anything may be erased by the owner of the tables. No role
-- of the API has the right to.
CREATE FUNCTION app.keep_legal() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM public.tenants t
                                   WHERE t.id = OLD.tenant_id AND t.status = 'closed') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'This record cannot be changed' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON tenant_legal
  FOR EACH ROW EXECUTE FUNCTION app.keep_legal();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON tenant_legal
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

CREATE TABLE tenant_agreements (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  -- The id of the request that saved it, so that one sent twice is saved once.
  id uuid NOT NULL,
  accepted_by uuid NOT NULL REFERENCES auth_users (id),
  -- The address they were signed in with. It may change later.
  accepted_email text NOT NULL CHECK (length(accepted_email) BETWEEN 3 AND 320),
  -- The newest row of the price sheet at that moment. Everything up to it is agreed to.
  price_id uuid NOT NULL,
  -- [{"dock", "name", "kind", "trialEndsAt"}]. Without the price of each: owners see the total only.
  features jsonb NOT NULL
    CHECK (jsonb_typeof(features) = 'array' AND octet_length(features::text) <= 20000),
  month_paise bigint NOT NULL CHECK (month_paise >= 0),
  -- The same if every feature on trial is kept.
  after_trials_paise bigint NOT NULL CHECK (after_trials_paise >= month_paise),
  terms_version integer NOT NULL,
  privacy_version integer NOT NULL,
  -- Empty: none was published.
  refunds_version integer,
  business_version integer,
  legal_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, price_id) REFERENCES tenant_prices (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_id) REFERENCES tenant_legal (tenant_id, id)
);
CREATE INDEX tenant_agreements_newest ON tenant_agreements (tenant_id, created_at DESC);
CREATE TRIGGER stamp BEFORE INSERT ON tenant_agreements
  FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_agreements
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

-- A yes is only ever to what stands there now, also if the API has a mistake. It runs as whoever
-- inserts, who sees this restaurant's rows. 40001: something changed at this moment, try again.
CREATE FUNCTION app.check_agreement() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  -- Each feature and how it is given, as in 'menu paid'.
  given text[];
  month bigint;
  after_trials bigint;
BEGIN
  -- The names of the features are in the code only, so here they just have to be there.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.features) f
              WHERE jsonb_typeof(f -> 'name') IS DISTINCT FROM 'string'
                 OR length(btrim(f ->> 'name')) NOT BETWEEN 1 AND 80) THEN
    RAISE EXCEPTION 'A feature has no name' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(array_agg(p.dock_id || ' ' || p.kind ORDER BY p.dock_id), '{}'),
         coalesce(sum(p.price_paise) FILTER (WHERE p.kind = 'paid'), 0),
         coalesce(sum(p.price_paise), 0)
    INTO given, month, after_trials
    FROM (SELECT DISTINCT ON (a.dock_id) a.dock_id, a.kind, a.price_paise
            FROM public.tenant_prices a WHERE a.tenant_id = NEW.tenant_id
           ORDER BY a.dock_id, a.created_at DESC, a.id DESC) p
   WHERE p.kind <> 'removed';
  IF NEW.price_id IS DISTINCT FROM (SELECT p.id FROM public.tenant_prices p
                                     WHERE p.tenant_id = NEW.tenant_id
                                     ORDER BY p.created_at DESC, p.id DESC LIMIT 1)
     OR NEW.legal_id IS DISTINCT FROM (SELECT l.id FROM public.tenant_legal l
                                        WHERE l.tenant_id = NEW.tenant_id
                                        ORDER BY l.created_at DESC, l.id DESC LIMIT 1)
     OR NEW.month_paise IS DISTINCT FROM month
     OR NEW.after_trials_paise IS DISTINCT FROM after_trials
     OR given IS DISTINCT FROM (SELECT coalesce(array_agg((f ->> 'dock') || ' ' || (f ->> 'kind')
                                                          ORDER BY f ->> 'dock'), '{}')
                                  FROM jsonb_array_elements(NEW.features) f)
     OR EXISTS (SELECT 1 FROM (VALUES ('terms', NEW.terms_version), ('privacy', NEW.privacy_version),
                                      ('refunds', NEW.refunds_version),
                                      ('business', NEW.business_version)) agreed (page, number)
                 WHERE agreed.number IS DISTINCT FROM
                       (SELECT max(v.number) FROM public.site_versions v WHERE v.page = agreed.page))
  THEN
    RAISE EXCEPTION 'The offer has changed' USING ERRCODE = 'serialization_failure';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_agreement BEFORE INSERT ON tenant_agreements
  FOR EACH ROW EXECUTE FUNCTION app.check_agreement();

ALTER TABLE tenant_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_agreements FORCE ROW LEVEL SECURITY;
-- For the owner's download of all their data.
-- Only for that role: together with the owner's rule below it would let a yes be given in
-- someone else's name.
CREATE POLICY tenant_rows ON tenant_agreements TO flicker_app
  USING (tenant_id = (SELECT app.tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.tenant_id()));
GRANT SELECT ON tenant_agreements TO flicker_app;

-- The owner, by their own email sign-in: their restaurants only, and a yes only in their own name
-- and only for one that is open.
GRANT SELECT, INSERT ON tenant_agreements TO flicker_auth;
CREATE POLICY auth_reads_own ON tenant_agreements FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
CREATE POLICY auth_agrees ON tenant_agreements FOR INSERT TO flicker_auth
  WITH CHECK (accepted_by = (SELECT app.user_id())
              AND tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                                 WHERE m.user_id = (SELECT app.user_id()))
              AND EXISTS (SELECT 1 FROM tenants t
                           WHERE t.id = tenant_agreements.tenant_id AND t.status = 'active'));
-- The rest of what adding up the total needs came with 0082. The API never sends the price of one
-- feature.
GRANT SELECT (trial_ends_at) ON tenant_prices TO flicker_auth;

-- The team reads those of the restaurants it sees, and can add none.
GRANT SELECT ON tenant_agreements TO flicker_admin;
CREATE POLICY admin_reads ON tenant_agreements FOR SELECT TO flicker_admin
  USING (tenant_id IN (SELECT t.id FROM tenants t));
