-- The public site's legal pages and business details (T-024). Each publish adds a row, so every
-- version keeps its date and who published it. No role that serves requests may change or delete
-- one. The words themselves are only ever typed into the admin panel, never written in the repo.
CREATE TABLE site_versions (
  page text NOT NULL CHECK (page IN ('privacy', 'terms', 'refunds', 'business')),
  -- 1, 2, 3 for each page. Two publishes at once cannot both take a number.
  number integer NOT NULL CHECK (number > 0),
  -- Plain text. 20,000 characters fit in one request in any script.
  body text NOT NULL CHECK (length(btrim(body)) > 0 AND length(body) <= 20000),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by uuid NOT NULL REFERENCES admin_members (user_id),
  PRIMARY KEY (page, number)
);

-- Visitors read the newest version. The panel reads them all and adds one.
GRANT SELECT ON site_versions TO flicker_app;
GRANT SELECT, INSERT ON site_versions TO flicker_admin;
CREATE TRIGGER superadmin_only BEFORE INSERT ON site_versions
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();
