-- A code on the owner's screen that adds one device, once, within a few minutes (T-112).
-- Only a hash of its secret is kept. Rows stay: they say who added which device, and how.

CREATE TABLE device_codes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  token_hash text NOT NULL,
  -- The owner who made it. Email accounts are in the other database.
  created_by uuid NOT NULL,
  -- What the new device will be.
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  outlet_id uuid NOT NULL,
  kitchen_screen boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  -- No link: the code is used up just before its device is written.
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id),
  CHECK ((used_at IS NULL) = (device_id IS NULL))
);
SELECT app.protect('device_codes');
GRANT SELECT, INSERT ON device_codes TO flicker_app;
GRANT UPDATE (expires_at, used_at, device_id) ON device_codes TO flicker_app;
