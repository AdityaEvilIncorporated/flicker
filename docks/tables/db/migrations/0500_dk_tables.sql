-- The floor (T-052): tables, the parties at them, and what each party still owes.
-- A tile's colour is never stored. It is worked out from what is here and what other docks answer.
-- Links are checked at the end of a transaction, so a party can be saved in any order.

CREATE TABLE dk_tables_sections (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_tables_sections_name ON dk_tables_sections (tenant_id, lower(name))
  WHERE archived_at IS NULL;
SELECT app.protect('dk_tables_sections');
GRANT SELECT, INSERT, UPDATE ON dk_tables_sections TO flicker_app;
GRANT SELECT ON dk_tables_sections TO flicker_jobs;

CREATE TABLE dk_tables_tables (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  section_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  seats integer NOT NULL CHECK (seats BETWEEN 1 AND 200),
  shape text NOT NULL DEFAULT 'square' CHECK (shape IN ('square', 'round', 'long')),
  -- Its place in lists and grids. It changes only when somebody rearranges the floor.
  position integer NOT NULL DEFAULT 0,
  -- Where it stands on the drawn floor. Null until somebody puts it there.
  plan_x integer CHECK (plan_x BETWEEN 0 AND 999),
  plan_y integer CHECK (plan_y BETWEEN 0 AND 999),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((plan_x IS NULL) = (plan_y IS NULL)),
  FOREIGN KEY (tenant_id, section_id) REFERENCES dk_tables_sections (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_tables_tables_name ON dk_tables_tables (tenant_id, lower(name))
  WHERE archived_at IS NULL;
CREATE INDEX dk_tables_tables_section ON dk_tables_tables (tenant_id, section_id);
SELECT app.protect('dk_tables_tables');
GRANT SELECT, INSERT, UPDATE ON dk_tables_tables TO flicker_app;
GRANT SELECT ON dk_tables_tables TO flicker_jobs;

-- One party's visit, from being seated until a waiter frees the table.
CREATE TABLE dk_tables_sittings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  guests integer CHECK (guests BETWEEN 1 AND 999),
  -- The waiter who last took them over.
  handler_staff_id uuid,
  -- Set by hand. What other docks know about orders goes before it.
  bill text NOT NULL DEFAULT 'none' CHECK (bill IN ('none', 'due', 'paid')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- Null when nobody signed in by PIN did it. The activity log then says who.
  ended_by uuid,
  -- The party this one joined, always the one that goes on.
  merged_into uuid,
  -- Only for a table closed although something was unpaid.
  unpaid_reason text
    CHECK (unpaid_reason IN ('left_without_paying', 'complimentary', 'mistake', 'other')),
  unpaid_note text CHECK (length(btrim(unpaid_note)) BETWEEN 1 AND 300),
  -- Null when only the hand mark said that a bill was due.
  unpaid_paise bigint CHECK (unpaid_paise > 0),
  approved_by uuid,
  PRIMARY KEY (tenant_id, id),
  CHECK (merged_into IS NULL OR (merged_into <> id AND ended_at IS NOT NULL)),
  CHECK (unpaid_reason IS NULL OR (ended_at IS NOT NULL AND merged_into IS NULL)),
  CHECK (unpaid_reason IS NOT NULL
         OR (unpaid_note IS NULL AND unpaid_paise IS NULL AND approved_by IS NULL)),
  FOREIGN KEY (tenant_id, merged_into) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_tables_sittings_open ON dk_tables_sittings (tenant_id) WHERE ended_at IS NULL;
CREATE INDEX dk_tables_sittings_merged ON dk_tables_sittings (tenant_id, merged_into)
  WHERE merged_into IS NOT NULL;
SELECT app.protect('dk_tables_sittings');
GRANT SELECT, INSERT, UPDATE ON dk_tables_sittings TO flicker_app;
GRANT SELECT ON dk_tables_sittings TO flicker_jobs;

-- Which tables a party has or had.
CREATE TABLE dk_tables_places (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  sitting_id uuid NOT NULL,
  table_id uuid NOT NULL,
  -- 0 is the main table.
  position integer NOT NULL,
  since timestamptz NOT NULL DEFAULT now(),
  -- The party moved away, or joined another.
  left_at timestamptz,
  -- The party had this table until the end.
  freed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (left_at IS NULL OR freed_at IS NULL),
  FOREIGN KEY (tenant_id, sitting_id) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, table_id) REFERENCES dk_tables_tables (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
-- One party at a time: of two people seating the same table, the database lets one through.
CREATE UNIQUE INDEX dk_tables_places_taken ON dk_tables_places (tenant_id, table_id)
  WHERE left_at IS NULL AND freed_at IS NULL;
CREATE INDEX dk_tables_places_sitting ON dk_tables_places (tenant_id, sitting_id);
SELECT app.protect('dk_tables_places');
GRANT SELECT, INSERT, UPDATE ON dk_tables_places TO flicker_app;
GRANT SELECT ON dk_tables_places TO flicker_jobs;

-- Diners' phones that scanned a table their party has left since. Without this, the next party at
-- that table would end their visit. `id` is the visit's.
CREATE TABLE dk_tables_moved_visits (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  sitting_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sitting_id) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_tables_moved_visits_sitting ON dk_tables_moved_visits (tenant_id, sitting_id);
SELECT app.protect('dk_tables_moved_visits');
GRANT SELECT, INSERT ON dk_tables_moved_visits TO flicker_app;
GRANT SELECT ON dk_tables_moved_visits TO flicker_jobs;

-- Orders of a party that other docks told about. Once served and paid, an order is no longer listed
-- as open, and this is how the floor knows that they paid. `id` is the order's.
CREATE TABLE dk_tables_orders (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  sitting_id uuid NOT NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sitting_id) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_tables_orders_sitting ON dk_tables_orders (tenant_id, sitting_id);
SELECT app.protect('dk_tables_orders');
GRANT SELECT, INSERT, UPDATE ON dk_tables_orders TO flicker_app;
GRANT SELECT ON dk_tables_orders TO flicker_jobs;

CREATE TABLE dk_tables_issues (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  sitting_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('late', 'wrong_item', 'quality', 'not_ordered', 'other')),
  order_id uuid,
  line_id uuid,
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  -- Null when a diner reported it.
  reported_by uuid,
  reported_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid,
  closed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sitting_id) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_tables_issues_sitting ON dk_tables_issues (tenant_id, sitting_id);
CREATE INDEX dk_tables_issues_open ON dk_tables_issues (tenant_id, reported_at)
  WHERE closed_at IS NULL;
SELECT app.protect('dk_tables_issues');
GRANT SELECT, INSERT, UPDATE ON dk_tables_issues TO flicker_app;
GRANT SELECT ON dk_tables_issues TO flicker_jobs;

-- What a device asked for, so that the same request sent again gets the first answer.
CREATE TABLE dk_tables_changes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  request_hash text NOT NULL,
  answer jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_tables_changes_old ON dk_tables_changes (tenant_id, created_at);
SELECT app.protect('dk_tables_changes');
GRANT SELECT, INSERT, UPDATE, DELETE ON dk_tables_changes TO flicker_app;
GRANT SELECT ON dk_tables_changes TO flicker_jobs;
