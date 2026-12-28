-- Kitchen (T-056). Nothing here is ever deleted: a cancelled item stays, marked as cancelled.
-- Links are checked at the end of a transaction.

-- The main station has the restaurant's own id. It takes whatever no other station does.
CREATE TABLE dk_kitchen_stations (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  target_minutes integer NOT NULL CHECK (target_minutes BETWEEN 1 AND 240),
  -- How this station hears of an order. At least one is always on.
  screen boolean NOT NULL,
  slip boolean NOT NULL,
  spoken boolean NOT NULL,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (screen OR slip OR spoken),
  CHECK (id <> tenant_id OR archived_at IS NULL)
);
SELECT app.protect('dk_kitchen_stations');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_stations TO flicker_app;
GRANT SELECT ON dk_kitchen_stations TO flicker_jobs;

-- Which station makes a menu item, or everything in a category. The item wins. The id is Menu's.
CREATE TABLE dk_kitchen_routes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('item', 'category')),
  -- Null: nothing chosen, as if there were no row.
  station_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, station_id) REFERENCES dk_kitchen_stations (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_kitchen_routes_station ON dk_kitchen_routes (tenant_id, station_id);
SELECT app.protect('dk_kitchen_routes');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_routes TO flicker_app;
GRANT SELECT ON dk_kitchen_routes TO flicker_jobs;

-- What the kitchen knows of an order. The id is the order's own.
CREATE TABLE dk_kitchen_orders (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- What the cook calls out: a table's name or a token.
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  -- Typed here by staff, so its lines are cancelled here too. Others are cancelled where they began.
  typed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_kitchen_orders');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_orders TO flicker_app;
GRANT SELECT ON dk_kitchen_orders TO flicker_jobs;

-- One thing one station is told: a new order, or a change to one. Never edited into another.
CREATE TABLE dk_kitchen_tickets (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  station_id uuid NOT NULL,
  -- What was sent together. The stations' parts of it share this and the number.
  batch_id uuid NOT NULL,
  mark text NOT NULL CHECK (mark IN ('new', 'added', 'cancelled', 'held', 'released')),
  -- Counts up from 1 each day in India.
  day date NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  item_ids uuid[] NOT NULL CHECK (cardinality(item_ids) > 0),
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  -- Why it was cancelled.
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  created_at timestamptz NOT NULL,
  -- Somebody has to say it aloud, and who did.
  to_tell boolean NOT NULL,
  told_at timestamptz,
  told_by uuid,
  -- Off the board: everything is served or cancelled, or the cook has seen the cancellation.
  done_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((mark = 'cancelled') = (reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_kitchen_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, station_id) REFERENCES dk_kitchen_stations (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_kitchen_tickets_order ON dk_kitchen_tickets (tenant_id, order_id);
CREATE INDEX dk_kitchen_tickets_batch ON dk_kitchen_tickets (tenant_id, batch_id);
CREATE INDEX dk_kitchen_tickets_number ON dk_kitchen_tickets (tenant_id, day, number);
CREATE INDEX dk_kitchen_tickets_board ON dk_kitchen_tickets (tenant_id, created_at, id)
  WHERE done_at IS NULL;
CREATE INDEX dk_kitchen_tickets_done ON dk_kitchen_tickets (tenant_id, done_at DESC, id DESC)
  WHERE done_at IS NOT NULL AND mark IN ('new', 'added');
CREATE INDEX dk_kitchen_tickets_to_tell ON dk_kitchen_tickets (tenant_id, created_at, id)
  WHERE to_tell AND told_at IS NULL;
SELECT app.protect('dk_kitchen_tickets');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_tickets TO flicker_app;
GRANT SELECT ON dk_kitchen_tickets TO flicker_jobs;

-- One thing to make. A line of an order is one item, and a combo is one for each of its parts.
CREATE TABLE dk_kitchen_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  line_id uuid NOT NULL,
  -- 0, or the place of the part in its combo from 1.
  part integer NOT NULL CHECK (part >= 0),
  -- The ticket it first came on.
  ticket_id uuid NOT NULL,
  station_id uuid NOT NULL,
  -- Menu's id, for marking it sold out. Null when staff typed it.
  menu_item_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  variant_name text,
  combo_name text,
  choices jsonb NOT NULL,
  note text,
  unit text NOT NULL CHECK (unit IN ('piece', 'gram')),
  quantity integer NOT NULL CHECK (quantity > 0),
  course integer CHECK (course BETWEEN 1 AND 9),
  held boolean NOT NULL,
  state text NOT NULL DEFAULT 'new'
    CHECK (state IN ('new', 'preparing', 'ready', 'served', 'cancelled')),
  -- When the kitchen could start. Null while held.
  start_at timestamptz,
  -- Time the kitchen asked for on top of the station's target.
  extra_minutes integer NOT NULL DEFAULT 0 CHECK (extra_minutes BETWEEN 0 AND 240),
  preparing_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  cancelled_at timestamptz,
  -- How far it was when it was cancelled.
  cancelled_from text CHECK (cancelled_from IN ('new', 'preparing', 'ready', 'served')),
  problem_at timestamptz,
  problem_note text CHECK (length(btrim(problem_note)) BETWEEN 1 AND 300),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, line_id, part),
  CHECK (NOT held OR (state = 'new' AND course IS NOT NULL)),
  CHECK (held = (start_at IS NULL) OR state = 'cancelled'),
  CHECK ((state = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((state = 'cancelled') = (cancelled_from IS NOT NULL)),
  CHECK (problem_note IS NULL OR problem_at IS NOT NULL),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_kitchen_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES dk_kitchen_tickets (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, station_id) REFERENCES dk_kitchen_stations (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_kitchen_items_order ON dk_kitchen_items (tenant_id, order_id);
CREATE INDEX dk_kitchen_items_ticket ON dk_kitchen_items (tenant_id, ticket_id);
CREATE INDEX dk_kitchen_items_ready ON dk_kitchen_items (tenant_id, ready_at)
  WHERE ready_at IS NOT NULL;
SELECT app.protect('dk_kitchen_items');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_items TO flicker_app;
GRANT SELECT ON dk_kitchen_items TO flicker_jobs;

-- Lines that were cancelled before the kitchen got them. If their ticket still comes, they are left
-- out. The id is the line's own.
CREATE TABLE dk_kitchen_stopped_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_kitchen_stopped_lines_order ON dk_kitchen_stopped_lines (tenant_id, order_id);
SELECT app.protect('dk_kitchen_stopped_lines');
GRANT SELECT, INSERT ON dk_kitchen_stopped_lines TO flicker_app;
GRANT SELECT ON dk_kitchen_stopped_lines TO flicker_jobs;

-- Slips waiting to be printed. Printing (D07) is not built yet.
CREATE TABLE dk_kitchen_slips (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  ticket_id uuid NOT NULL,
  -- Printed again on request, and marked COPY.
  copy boolean NOT NULL,
  created_at timestamptz NOT NULL,
  printed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES dk_kitchen_tickets (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_kitchen_slips_ticket ON dk_kitchen_slips (tenant_id, ticket_id);
CREATE INDEX dk_kitchen_slips_waiting ON dk_kitchen_slips (tenant_id, created_at, id)
  WHERE printed_at IS NULL;
SELECT app.protect('dk_kitchen_slips');
GRANT SELECT, INSERT, UPDATE ON dk_kitchen_slips TO flicker_app;
GRANT SELECT ON dk_kitchen_slips TO flicker_jobs;

-- Each change made on the kitchen's own screens, by the id its sender made, so that a repeat has
-- one effect. The base remembers calls from other docks.
CREATE TABLE dk_kitchen_changes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z_]{1,40}$'),
  request_hash text NOT NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_kitchen_changes');
GRANT SELECT, INSERT ON dk_kitchen_changes TO flicker_app;
GRANT SELECT ON dk_kitchen_changes TO flicker_jobs;
