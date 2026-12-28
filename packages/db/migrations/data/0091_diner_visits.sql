-- One phone at one place, from its scan until the place is freed or half a day has passed (T-035).
-- Nothing here says who the diner is.

CREATE TABLE diner_visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  code_id uuid NOT NULL,
  place_id uuid NOT NULL,
  token_hash text NOT NULL,
  started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, code_id) REFERENCES public_codes (tenant_id, id),
  CHECK (expires_at > started_at)
);
CREATE INDEX diner_visits_open ON diner_visits (tenant_id, place_id) WHERE ended_at IS NULL;
SELECT app.protect('diner_visits');
GRANT SELECT, INSERT ON diner_visits TO flicker_app;
GRANT UPDATE (ended_at) ON diner_visits TO flicker_app;
