-- The public site's legal pages and business details (T-024). Each publish adds a row, so every
-- version keeps its date and who published it. No role, not even the owner of the tables, may
-- change or delete one. The words themselves are only ever typed into the admin panel, never
-- written in the repo.
CREATE TABLE site_versions (
  page text NOT NULL CHECK (page IN ('privacy', 'terms', 'refunds', 'business')),
  -- 1, 2, 3 for each page. Two publishes at once cannot both take a number.
  number integer NOT NULL CHECK (number > 0),
  -- Plain text. 20,000 characters fit in one request in any script.
  body text NOT NULL CHECK (btrim(body, E' \t\r\n') <> '' AND length(body) <= 20000),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by uuid NOT NULL REFERENCES admin_members (user_id),
  PRIMARY KEY (page, number)
);

-- Visitors read the newest version. Signup records the version number. The panel reads them all
-- and adds one.
GRANT SELECT (page, number, body, published_at) ON site_versions TO flicker_app;
GRANT SELECT (page, number) ON site_versions TO flicker_auth;
GRANT SELECT, INSERT ON site_versions TO flicker_admin;
CREATE TRIGGER superadmin_only BEFORE INSERT ON site_versions
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();

-- Every published version stays as it was, also against the owner of the tables.
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON site_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_change();

-- The database stamps when it was published and checks who published it, so flicker_admin cannot
-- spoof either.
CREATE FUNCTION app.stamp_site_version() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'flicker_admin' AND NEW.published_by IS DISTINCT FROM app.user_id() THEN
    RAISE EXCEPTION 'Only the signed-in superadmin may publish' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.published_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER stamp BEFORE INSERT ON site_versions
  FOR EACH ROW EXECUTE FUNCTION app.stamp_site_version();
