-- Records that arrived from devices (T-011). One row for each, for ever: the row is how a record
-- that is sent twice is recognised, months later too.

CREATE TABLE sync_records (
  tenant_id uuid NOT NULL,
  -- Made on the device. The dock's own row has the same id.
  id uuid NOT NULL,
  kind text NOT NULL CHECK (length(kind) BETWEEN 3 AND 80),
  -- The device it was made on, and whose PIN was entered there. Empty: this could not be proved.
  device_id uuid NOT NULL,
  staff_id uuid,
  made_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  -- saved: done. review: done, and staff should look. held: not applied until a manager decides.
  status text NOT NULL CHECK (status IN ('saved', 'review', 'held', 'dismissed')),
  -- A code such as pin_changed, never what a person typed.
  reason text CHECK (reason ~ '^[a-z][a-z0-9_]{0,59}$'),
  -- Of what was sent. Tells a repeat from another record with the same id. Not a key.
  fingerprint text NOT NULL,
  -- What the device sent, kept only while a person may still need it.
  body text,
  decided_by uuid,
  decided_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES staff (tenant_id, id),
  CHECK ((status = 'saved') = (body IS NULL)),
  CHECK (status IN ('saved', 'dismissed') OR reason IS NOT NULL),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL))
);
CREATE INDEX sync_records_open ON sync_records (tenant_id, received_at)
  WHERE status IN ('held', 'review');
SELECT app.protect('sync_records');
GRANT SELECT, INSERT ON sync_records TO flicker_app;
GRANT UPDATE (status, reason, body, decided_by, decided_at) ON sync_records TO flicker_app;
