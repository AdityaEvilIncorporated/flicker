-- Waiter calls, reminders about waiting orders, and pausing QR orders (D08 / T-043).

CREATE TABLE dk_qr_calls (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  place_id uuid NOT NULL,
  place_kind text NOT NULL CHECK (place_kind IN ('table', 'room', 'outdoor')),
  place_name text NOT NULL CHECK (length(btrim(place_name)) BETWEEN 1 AND 120),
  place_owner text NOT NULL CHECK (place_owner IN ('table', 'spot')),
  sitting_id uuid,
  reason text NOT NULL CHECK (reason IN ('water', 'order_help', 'bill', 'clean', 'other')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  opened_at timestamptz NOT NULL,
  opened_by_visit_id uuid NOT NULL,
  handler_staff_id uuid,
  -- How far the alert has spread: 0 last handler, 1 all waiters, 2 also the manager.
  alert_level smallint NOT NULL DEFAULT 0 CHECK (alert_level BETWEEN 0 AND 2),
  taken_at timestamptz,
  taken_by_staff_id uuid,
  closed_at timestamptz,
  closed_as text CHECK (closed_as IS NULL OR closed_as IN ('done', 'cancelled', 'left', 'merged')),
  closed_by_staff_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((taken_at IS NULL) = (taken_by_staff_id IS NULL)),
  CHECK ((closed_at IS NULL) = (closed_as IS NULL))
);
-- One open call for each reason, for a party, or for a table whose party is not seated yet.
CREATE UNIQUE INDEX dk_qr_calls_one_open_sitting_idx
  ON dk_qr_calls (tenant_id, sitting_id, reason)
  WHERE closed_at IS NULL AND sitting_id IS NOT NULL;
CREATE UNIQUE INDEX dk_qr_calls_one_open_unseated_idx
  ON dk_qr_calls (tenant_id, place_id, reason)
  WHERE closed_at IS NULL AND sitting_id IS NULL;
CREATE INDEX dk_qr_calls_open_idx
  ON dk_qr_calls (tenant_id, opened_at, id)
  WHERE closed_at IS NULL;
SELECT app.protect('dk_qr_calls');
GRANT SELECT, INSERT, UPDATE ON dk_qr_calls TO flicker_app;

-- One row for each restaurant: the dock only ever reads and writes the one whose id is the restaurant's.
CREATE TABLE dk_qr_service (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  wait_minutes integer CHECK (wait_minutes IS NULL OR wait_minutes BETWEEN 1 AND 240),
  updated_by_staff_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_qr_service');
GRANT SELECT, INSERT, UPDATE ON dk_qr_service TO flicker_app;

-- How often staff have been reminded of a waiting order.
ALTER TABLE dk_qr_orders ADD COLUMN reminders integer NOT NULL DEFAULT 0 CHECK (reminders >= 0);
