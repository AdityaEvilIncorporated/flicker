-- Signup (T-016): an owner asks for their restaurant themselves. The API does it as flicker_auth,
-- with app.user_id() set to the owner's own checked sign-in. A restaurant made this way waits:
-- only the admin panel can open it.

ALTER TABLE tenants ADD COLUMN created_by uuid REFERENCES auth_users (id);
-- One request waiting at a time for each person, also when two arrive together.
CREATE UNIQUE INDEX tenants_one_waiting ON tenants (created_by) WHERE status = 'pending';

GRANT SELECT (city, created_by, created_at) ON tenants TO flicker_auth;
-- The status is not among these columns, so a new restaurant is always pending.
GRANT INSERT (id, name, city, created_by) ON tenants TO flicker_auth;
CREATE POLICY auth_own_signups ON tenants FOR SELECT TO flicker_auth
  USING (created_by = (SELECT app.user_id()));
CREATE POLICY auth_signup ON tenants FOR INSERT TO flicker_auth
  WITH CHECK (created_by = (SELECT app.user_id()) AND status = 'pending');

-- Nobody can make themselves a member of a restaurant other than the one they are asking for. A
-- trigger checks that, because a row rule that reads tenants would go round in a circle: the rules
-- on tenants read tenant_members.
GRANT INSERT (tenant_id, user_id) ON tenant_members TO flicker_auth;
CREATE POLICY auth_join_own_signup ON tenant_members FOR INSERT TO flicker_auth
  WITH CHECK (user_id = (SELECT app.user_id()));
CREATE FUNCTION app.join_own_signup() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_auth' AND NOT EXISTS (
    SELECT 1 FROM public.tenants t
     WHERE t.id = NEW.tenant_id AND t.created_by = app.user_id() AND t.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Not your request' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER join_own_signup BEFORE INSERT ON tenant_members
  FOR EACH ROW EXECUTE FUNCTION app.join_own_signup();

-- What the owner agreed to when asking. The versions come with the editable pages (T-024).
ALTER TABLE signup_requests
  ADD COLUMN agreed_at timestamptz,
  ADD COLUMN terms_version text CHECK (length(terms_version) <= 60),
  ADD COLUMN privacy_version text CHECK (length(privacy_version) <= 60);

GRANT SELECT,
  INSERT (tenant_id, contact_name, contact_email, contact_phone, business_type, dock_ids,
          agreed_at, terms_version, privacy_version),
  UPDATE (answer, updated_at)
  ON signup_requests TO flicker_auth;
CREATE POLICY auth_reads_own ON signup_requests FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
CREATE POLICY auth_asks ON signup_requests FOR INSERT TO flicker_auth
  WITH CHECK (
    state = 'new'
    AND tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                       WHERE m.user_id = (SELECT app.user_id()))
    AND EXISTS (SELECT 1 FROM tenants t
                 WHERE t.id = signup_requests.tenant_id
                   AND t.created_by = (SELECT app.user_id())
                   AND t.status = 'pending')
  );
-- An answer only while the team is waiting for one.
CREATE POLICY auth_answers ON signup_requests FOR UPDATE TO flicker_auth
  USING (state = 'question' AND tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                                               WHERE m.user_id = (SELECT app.user_id())))
  WITH CHECK (state = 'question');

-- The signup page adds up the price of what is picked. Only what is on sale matters to it.
GRANT SELECT (dock_id, price_paise, release) ON price_list TO flicker_auth;
