-- Who did what, for every action that touches money, staff, devices or the restaurant's data (T-014).
-- Rows are added in the same transaction as the action. Nobody changes or removes one.

CREATE TABLE activity_log (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Always the server's clock: the rule below replaces whatever was sent.
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- staff: by PIN on a device. owner: signed in by email. platform: the people who run Flicker.
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'owner', 'platform')),
  staff_id uuid,
  user_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, when the person could not do it alone.
  approved_by uuid,
  action text NOT NULL
    CHECK (length(action) <= 60 AND action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  record_id uuid,
  amount_paise bigint,
  -- Ids, codes and numbers only. Never a name, a phone number or a PIN.
  details jsonb NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 2000),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES staff (tenant_id, id),
  CHECK ((actor_kind = 'staff') = (staff_id IS NOT NULL AND device_id IS NOT NULL)),
  CHECK ((actor_kind = 'owner') = (user_id IS NOT NULL))
);
CREATE INDEX activity_log_newest ON activity_log (tenant_id, at DESC, id DESC);
SELECT app.protect('activity_log');
GRANT SELECT, INSERT ON activity_log TO flicker_app;

CREATE FUNCTION app.stamp_activity() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER stamp BEFORE INSERT ON activity_log
  FOR EACH ROW EXECUTE FUNCTION app.stamp_activity();

-- The app has no right to change rows. This also stops the owner of the table, so a later
-- migration or a person at the database cannot do it by accident.
CREATE FUNCTION app.refuse_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'The activity log cannot be changed' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON activity_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();
