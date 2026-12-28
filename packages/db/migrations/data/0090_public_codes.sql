-- Printed codes that open one place in one restaurant without a login (T-035).
-- A place is a table, a room, a counter or a menu. The dock that owns it keeps its name.

-- The code someone scanned, set for one transaction by packages/db. Empty matches no row.
CREATE FUNCTION app.public_code() RETURNS text LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.public_code', true), '');
GRANT EXECUTE ON FUNCTION app.public_code() TO flicker_app;

CREATE TABLE public_codes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  place_id uuid NOT NULL,
  -- 80 random bits, so two are never the same. A unique key without the restaurant is not allowed,
  -- so if it did happen, neither code would open anything.
  code text NOT NULL CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{16}$'),
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX public_codes_in_use ON public_codes (tenant_id, place_id)
  WHERE retired_at IS NULL;
CREATE INDEX public_codes_code ON public_codes (code) WHERE retired_at IS NULL;
SELECT app.protect('public_codes');
GRANT SELECT, INSERT ON public_codes TO flicker_app;
GRANT UPDATE (retired_at) ON public_codes TO flicker_app;

-- The one way to find a restaurant without being signed in: whoever holds a code in use sees the
-- row of that code and no other.
CREATE POLICY holder_of_code ON public_codes FOR SELECT TO flicker_app
  USING (code = (SELECT app.public_code()) AND retired_at IS NULL);
