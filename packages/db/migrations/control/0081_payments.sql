-- Payments recorded by hand, and two team rules (T-063).

ALTER TABLE admin_members ADD COLUMN may_record_payments boolean NOT NULL DEFAULT false;
GRANT UPDATE (may_record_payments) ON admin_members TO flicker_admin;

-- A sign-in from before this moment no longer opens the panel. Set whenever someone is taken off the
-- team or put back, whatever does it.
ALTER TABLE admin_members ADD COLUMN signed_out_at timestamptz;
CREATE FUNCTION app.end_sign_ins() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.active IS DISTINCT FROM OLD.active THEN
    NEW.signed_out_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER end_sign_ins BEFORE UPDATE ON admin_members
  FOR EACH ROW EXECUTE FUNCTION app.end_sign_ins();

CREATE FUNCTION app.may_record_payments() RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
  RETURN EXISTS (SELECT 1 FROM public.admin_members m
                  WHERE m.user_id = app.user_id() AND m.active
                    AND (m.level = 'superadmin' OR m.may_record_payments));
GRANT EXECUTE ON FUNCTION app.may_record_payments() TO flicker_admin;

-- Only added to. A wrong entry is corrected by a new one that names it; an amount of 0 cancels it.
CREATE TABLE tenant_payments (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise BETWEEN 0 AND 10000000000),
  paid_on date NOT NULL,
  -- The UPI reference, without spaces, in capitals.
  reference text NOT NULL CHECK (reference ~ '^[A-Z0-9-]{4,40}$'),
  period_from date NOT NULL,
  period_to date NOT NULL,
  corrects uuid,
  note text CHECK (length(btrim(note)) BETWEEN 5 AND 500),
  recorded_by uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- One correction of an entry, so two screens cannot both replace it.
  UNIQUE (tenant_id, corrects),
  FOREIGN KEY (tenant_id, corrects) REFERENCES tenant_payments (tenant_id, id),
  CHECK (corrects IS DISTINCT FROM id),
  CHECK (period_to >= period_from AND period_to - period_from <= 800),
  CHECK (amount_paise > 0 OR corrects IS NOT NULL),
  CHECK (corrects IS NULL OR note IS NOT NULL)
);

-- One payment is one entry: a reference cannot count twice for a restaurant, also if the API has a
-- mistake. The lock makes two entries at the same moment take turns. It runs as whoever inserts, so
-- it sees only what they see, which is all of this restaurant's payments.
CREATE FUNCTION app.one_reference() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(NEW.tenant_id::text || NEW.reference, 0));
  IF NEW.amount_paise > 0 AND EXISTS (
    SELECT 1 FROM public.tenant_payments p
     WHERE p.tenant_id = NEW.tenant_id AND p.reference = NEW.reference AND p.amount_paise > 0
       AND p.id IS DISTINCT FROM NEW.corrects
       AND NOT EXISTS (SELECT 1 FROM public.tenant_payments c
                        WHERE c.tenant_id = p.tenant_id AND c.corrects = p.id)
  ) THEN
    RAISE EXCEPTION 'This reference is already recorded' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER one_reference BEFORE INSERT ON tenant_payments
  FOR EACH ROW EXECUTE FUNCTION app.one_reference();

ALTER TABLE tenant_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_reads ON tenant_payments FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_adds ON tenant_payments FOR INSERT TO flicker_admin
  WITH CHECK (recorded_by = (SELECT app.user_id()) AND (SELECT app.may_record_payments())
              AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT, INSERT ON tenant_payments TO flicker_admin;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();
CREATE TRIGGER stamp BEFORE INSERT ON tenant_payments
  FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
