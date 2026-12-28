-- Shared devices, the staff who use them, and their PINs (T-007).
-- Rows are never deleted: bills and the activity log keep pointing at them.

CREATE TABLE devices (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- Starts every bill number made on this device. Never changed and never given out again.
  bill_series text NOT NULL CHECK (bill_series ~ '^[A-HJ-NP-Z]{1,3}$'),
  idle_lock_minutes integer NOT NULL DEFAULT 5 CHECK (idle_lock_minutes BETWEEN 1 AND 720),
  token_hash text NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bill_series),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
);
CREATE UNIQUE INDEX devices_name_in_use ON devices (tenant_id, lower(btrim(name)))
  WHERE revoked_at IS NULL;
SELECT app.protect('devices');
GRANT SELECT, INSERT ON devices TO flicker_app;
GRANT UPDATE (name, idle_lock_minutes, token_hash, revoked_at, updated_at) ON devices TO flicker_app;

CREATE TABLE staff (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier', 'waiter', 'kitchen')),
  pin_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('staff');
GRANT SELECT, INSERT ON staff TO flicker_app;
GRANT UPDATE (name, role, pin_hash, active, updated_at) ON staff TO flicker_app;

CREATE TABLE staff_sessions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  device_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  token_hash text NOT NULL,
  last_seen_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff (tenant_id, id)
);
-- One person at a time on a device.
CREATE UNIQUE INDEX staff_sessions_open ON staff_sessions (tenant_id, device_id)
  WHERE ended_at IS NULL;
CREATE INDEX staff_sessions_device ON staff_sessions (tenant_id, device_id, last_seen_at);
CREATE INDEX staff_sessions_staff ON staff_sessions (tenant_id, staff_id) WHERE ended_at IS NULL;
SELECT app.protect('staff_sessions');
GRANT SELECT, INSERT ON staff_sessions TO flicker_app;
GRANT UPDATE (last_seen_at, ended_at) ON staff_sessions TO flicker_app;

-- Wrong PINs in a row, per person per device, for sign-in and approvals together. Counting per
-- person means a waiter's own correct PIN never clears their guesses at the manager's PIN.
CREATE TABLE pin_attempts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  device_id uuid NOT NULL,
  staff_id uuid NOT NULL,
  failed integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
  locks integer NOT NULL DEFAULT 0 CHECK (locks >= 0),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, device_id, staff_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff (tenant_id, id)
);
SELECT app.protect('pin_attempts');
GRANT SELECT, INSERT ON pin_attempts TO flicker_app;
GRANT UPDATE (failed, locks, locked_until, updated_at) ON pin_attempts TO flicker_app;

-- A manager's PIN given for one action on one record. Used once, within a few minutes.
CREATE TABLE staff_approvals (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  device_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  approved_by uuid NOT NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 60),
  record_id uuid NOT NULL,
  amount_paise bigint CHECK (amount_paise >= 0),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES staff (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES staff (tenant_id, id)
);
SELECT app.protect('staff_approvals');
GRANT SELECT, INSERT ON staff_approvals TO flicker_app;
GRANT UPDATE (used_at) ON staff_approvals TO flicker_app;
