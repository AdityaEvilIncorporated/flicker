-- Messages between docks (T-010). A dock saves an event with its own change, in one transaction.
-- The dispatcher then gives it to each dock that listens. Rows are never deleted: they are how a
-- repeat is recognised.

-- Ids only. There is deliberately no column that could hold a name, a phone number or an amount.
CREATE TABLE events (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type ~ '^[a-z][a-z0-9._-]{0,79}$'),
  record_id uuid NOT NULL,
  -- The change that caused it. The device keeps this id when it sends the change again.
  change_id uuid NOT NULL,
  -- Not now(): two events of one transaction must keep their order.
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- When its deliveries were made, one for each dock that listens.
  sorted_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, type, record_id, change_id)
);
CREATE INDEX events_unsorted ON events (tenant_id, sent_at) WHERE sorted_at IS NULL;
SELECT app.protect('events');
GRANT SELECT, INSERT ON events TO flicker_app;
GRANT UPDATE (sorted_at) ON events TO flicker_app;

CREATE TABLE event_deliveries (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  -- skipped: the restaurant had this dock switched off.
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'skipped')),
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  next_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, event_id, dock_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES events (tenant_id, id),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX event_deliveries_pending ON event_deliveries (tenant_id, next_at)
  WHERE status = 'pending';
SELECT app.protect('event_deliveries');
GRANT SELECT, INSERT ON event_deliveries TO flicker_app;
GRANT UPDATE (status, failures, next_at, finished_at) ON event_deliveries TO flicker_app;
