-- What visitors write in the forms of the public site (T-119). Personal data: the API adds a row and
-- cannot read one, and only those of the team who approve restaurants see them.
CREATE TABLE enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Which form it came from.
  about text NOT NULL CHECK (about IN ('contact', 'demo', 'pricing', 'help')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  -- A phone number or an email address, as they typed it. Nobody has checked it.
  reach text NOT NULL CHECK (length(btrim(reach)) BETWEEN 5 AND 200),
  restaurant text CHECK (length(btrim(restaurant)) BETWEEN 1 AND 200),
  message text CHECK (length(btrim(message)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Tapping Send twice is one message.
  sent_on date NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date,
  done_at timestamptz,
  done_by uuid REFERENCES admin_members (user_id),
  CHECK ((done_at IS NULL) = (done_by IS NULL))
);
CREATE UNIQUE INDEX enquiries_once
  ON enquiries (sent_on, about, md5(name || E'\n' || reach || E'\n' || coalesce(restaurant, '')
                                    || E'\n' || coalesce(message, '')));
CREATE INDEX enquiries_newest ON enquiries (created_at DESC);

ALTER TABLE enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries FORCE ROW LEVEL SECURITY;
GRANT INSERT (about, name, reach, restaurant, message) ON enquiries TO flicker_app;
CREATE POLICY site_adds ON enquiries FOR INSERT TO flicker_app WITH CHECK (done_at IS NULL);

GRANT SELECT, DELETE, UPDATE (done_at, done_by) ON enquiries TO flicker_admin;
CREATE POLICY admin_enquiries ON enquiries TO flicker_admin
  USING ((SELECT app.may_approve()))
  WITH CHECK ((SELECT app.may_approve())
              AND (done_by IS NULL OR done_by = (SELECT app.user_id())));
