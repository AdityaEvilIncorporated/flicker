-- The agreement that our team fills in while approving (T-120), and numbers a restaurant may not have.

-- Many small restaurants have neither number. Empty: they have none, or have not given it. Only the
-- length is checked. A restaurant without a GSTIN never charges GST on a bill, as before.
ALTER TABLE tenant_legal
  ALTER COLUMN fssai DROP NOT NULL,
  DROP CONSTRAINT tenant_legal_fssai_check,
  DROP CONSTRAINT tenant_legal_gstin_check,
  ADD CONSTRAINT tenant_legal_fssai_check CHECK (fssai ~ '^[0-9]{14}$'),
  ADD CONSTRAINT tenant_legal_gstin_check CHECK (gstin ~ '^[0-9A-Z]{15}$');
-- Our team completes the details for the owner, who reads them before the yes. Each is a new row.
GRANT INSERT ON tenant_legal TO flicker_admin;
CREATE POLICY admin_adds ON tenant_legal FOR INSERT TO flicker_admin
  WITH CHECK ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));

-- What our team wrote into the agreement besides features and prices. The newest counts. None: the
-- restaurant was approved before this, or by a caller that sent none.
CREATE TABLE tenant_deals (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  id uuid NOT NULL,
  -- Who agrees for the restaurant, by name.
  signatory text NOT NULL CHECK (length(btrim(signatory)) BETWEEN 1 AND 120),
  -- What was agreed with this restaurant only, in plain words. Empty: nothing.
  notes text CHECK (length(btrim(notes)) BETWEEN 1 AND 2000),
  set_by uuid NOT NULL REFERENCES admin_members (user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX tenant_deals_newest ON tenant_deals (tenant_id, created_at DESC);
CREATE TRIGGER stamp BEFORE INSERT ON tenant_deals
  FOR EACH ROW EXECUTE FUNCTION app.stamp_now();
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_deals
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

ALTER TABLE tenant_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_deals FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_reads ON tenant_deals FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_adds ON tenant_deals FOR INSERT TO flicker_admin
  WITH CHECK (set_by = (SELECT app.user_id()) AND (SELECT app.is_admin())
              AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT, INSERT ON tenant_deals TO flicker_admin;
-- The owner, by their own email sign-in. Not who set it.
GRANT SELECT (tenant_id, id, signatory, notes, created_at) ON tenant_deals TO flicker_auth;
CREATE POLICY auth_reads_own ON tenant_deals FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));

ALTER TABLE tenant_agreements
  ADD COLUMN deal_id uuid,
  ADD FOREIGN KEY (tenant_id, deal_id) REFERENCES tenant_deals (tenant_id, id);

-- Beside the checks of the price and the setup cost: the yes is to the newest words.
CREATE FUNCTION app.check_agreed_deal() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.deal_id IS DISTINCT FROM (SELECT d.id FROM public.tenant_deals d
                                    WHERE d.tenant_id = NEW.tenant_id
                                    ORDER BY d.created_at DESC, d.id DESC LIMIT 1) THEN
    RAISE EXCEPTION 'The offer has changed' USING ERRCODE = 'serialization_failure';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_agreed_deal BEFORE INSERT ON tenant_agreements
  FOR EACH ROW EXECUTE FUNCTION app.check_agreed_deal();
