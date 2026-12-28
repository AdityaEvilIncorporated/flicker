-- A restaurant's own customers (T-036, B00.04). The same person at two restaurants is two records.
-- Nothing here can be removed: deleting a customer empties the name and phone and keeps the id, so
-- that bills pointing to it stay as they are.

CREATE TABLE customers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  -- Always with the country code and no spaces, so that one number is written in one way only.
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (CASE WHEN deleted_at IS NULL THEN num_nonnulls(name, phone) > 0
              ELSE num_nonnulls(name, phone) = 0 END)
);
CREATE UNIQUE INDEX customers_phone ON customers (tenant_id, phone);
CREATE INDEX customers_newest ON customers (tenant_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
-- A changed row leaves its old copy in the file until it is cleaned up. Here one is enough to start
-- that, instead of a fifth of the table (L-113). Without the last setting, a clean-up of few rows
-- skips the indexes, and customers_phone would keep the whole number.
ALTER TABLE customers SET (
  autovacuum_vacuum_threshold = 0,
  autovacuum_vacuum_scale_factor = 0,
  vacuum_index_cleanup = on
);
SELECT app.protect('customers');
GRANT SELECT, INSERT, UPDATE ON customers TO flicker_app;

-- Requests to add somebody who was already there, under another id. Without this, such a request sent
-- again after that customer was deleted would add them once more.
CREATE TABLE customer_repeats (
  tenant_id uuid NOT NULL,
  -- The id that the request brought.
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
SELECT app.protect('customer_repeats');
GRANT SELECT, INSERT ON customer_repeats TO flicker_app;

-- Every yes and no to messages. The newest one counts, and no row means no.
CREATE TABLE customer_consents (
  tenant_id uuid NOT NULL,
  -- The request's record id, so a repeat sent late never undoes a newer answer.
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  agreed boolean NOT NULL,
  -- Where it was given. Only an owner away from the counter can take one back without a place.
  outlet_id uuid,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  CHECK (NOT agreed OR outlet_id IS NOT NULL)
);
CREATE INDEX customer_consents_newest
  ON customer_consents (tenant_id, customer_id, at DESC, id DESC);
SELECT app.protect('customer_consents');
GRANT SELECT, INSERT ON customer_consents TO flicker_app;
