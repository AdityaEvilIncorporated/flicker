-- QR ordering tables (D08 / T-042). History is append-only; no DELETE is granted to flicker_app.

CREATE TABLE dk_qr_places (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('table', 'room', 'outdoor')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  section text CHECK (section IS NULL OR length(btrim(section)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  sitting_id uuid,
  sitting_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_qr_places');
GRANT SELECT, INSERT, UPDATE ON dk_qr_places TO flicker_app;

CREATE TABLE dk_qr_sittings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('spot', 'table')),
  place_id uuid NOT NULL,
  place_name text NOT NULL CHECK (length(btrim(place_name)) BETWEEN 1 AND 120),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  merged_into_sitting_id uuid,
  ended_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_qr_sittings_one_open_spot_idx
  ON dk_qr_sittings (tenant_id, place_id)
  WHERE owner_kind = 'spot' AND ended_at IS NULL;
CREATE INDEX dk_qr_sittings_place_idx
  ON dk_qr_sittings (tenant_id, place_id, started_at DESC);
SELECT app.protect('dk_qr_sittings');
GRANT SELECT, INSERT, UPDATE ON dk_qr_sittings TO flicker_app;

CREATE TABLE dk_qr_carts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  place_id uuid NOT NULL,
  sitting_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dk_qr_carts_one_open_pre_sitting_idx
  ON dk_qr_carts (tenant_id, place_id)
  WHERE status = 'open' AND sitting_id IS NULL;
CREATE UNIQUE INDEX dk_qr_carts_one_open_sitting_idx
  ON dk_qr_carts (tenant_id, sitting_id)
  WHERE status = 'open' AND sitting_id IS NOT NULL;
SELECT app.protect('dk_qr_carts');
GRANT SELECT, INSERT, UPDATE ON dk_qr_carts TO flicker_app;

CREATE TABLE dk_qr_visit_links (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  visit_id uuid NOT NULL,
  place_id uuid NOT NULL,
  sitting_id uuid,
  cart_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, visit_id),
  FOREIGN KEY (tenant_id, cart_id) REFERENCES dk_qr_carts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_qr_visit_links_sitting_idx
  ON dk_qr_visit_links (tenant_id, sitting_id)
  WHERE sitting_id IS NOT NULL;
CREATE INDEX dk_qr_visit_links_cart_idx
  ON dk_qr_visit_links (tenant_id, cart_id)
  WHERE cart_id IS NOT NULL;
SELECT app.protect('dk_qr_visit_links');
GRANT SELECT, INSERT, UPDATE ON dk_qr_visit_links TO flicker_app;

CREATE TABLE dk_qr_cart_items (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  cart_id uuid NOT NULL,
  item_id uuid NOT NULL,
  variant_id uuid,
  choices jsonb NOT NULL DEFAULT '[]'::jsonb,
  amount jsonb NOT NULL,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  added_by_visit_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'removed', 'sent')),
  sent_order_id uuid,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cart_id) REFERENCES dk_qr_carts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((state = 'sent') = (sent_order_id IS NOT NULL)),
  CHECK ((state = 'removed') = (removed_at IS NOT NULL))
);
CREATE INDEX dk_qr_cart_items_active_idx
  ON dk_qr_cart_items (tenant_id, cart_id, created_at, id)
  WHERE state = 'active';
SELECT app.protect('dk_qr_cart_items');
GRANT SELECT, INSERT, UPDATE ON dk_qr_cart_items TO flicker_app;

CREATE TABLE dk_qr_orders (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  place_id uuid NOT NULL,
  place_kind text NOT NULL CHECK (place_kind IN ('table', 'room', 'outdoor')),
  place_name text NOT NULL CHECK (length(btrim(place_name)) BETWEEN 1 AND 120),
  place_owner text NOT NULL CHECK (place_owner IN ('table', 'spot')),
  sitting_id uuid,
  sent_by_visit_id uuid NOT NULL,
  channel text NOT NULL DEFAULT 'dine_in' CHECK (channel IN ('dine_in', 'parcel', 'delivery')),
  status text NOT NULL CHECK (status IN ('waiting', 'accepted', 'rejected', 'withdrawn')),
  storage text NOT NULL CHECK (storage IN ('waiting', 'orders_dock', 'kept', 'closed')),
  stage text NOT NULL CHECK (stage IN ('draft', 'waiting', 'accepted', 'preparing', 'ready', 'served', 'collected', 'cancelled')),
  marked_paid boolean NOT NULL DEFAULT false,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  total_paise bigint NOT NULL CHECK (total_paise >= 0 AND total_paise <= 1000000000000),
  reject_reason text CHECK (reject_reason IS NULL OR length(btrim(reject_reason)) BETWEEN 1 AND 120),
  auto_accepted boolean NOT NULL DEFAULT false,
  accepted_by_staff_id uuid,
  accepted_by_kind text CHECK (accepted_by_kind IS NULL OR accepted_by_kind IN ('staff', 'owner', 'auto')),
  accepted_at timestamptz,
  decided_by_staff_id uuid,
  decided_by_kind text CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('staff', 'owner', 'system')),
  rejected_at timestamptz,
  withdrawn_at timestamptz,
  withdrawn_by_visit_id uuid,
  sent_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'waiting') = (storage = 'waiting')),
  CHECK ((status = 'accepted') = (storage IN ('orders_dock', 'kept'))),
  CHECK ((status IN ('rejected', 'withdrawn')) = (storage = 'closed')),
  CHECK (status <> 'rejected' OR reject_reason IS NOT NULL),
  CHECK (status <> 'accepted' OR accepted_at IS NOT NULL),
  CHECK (status <> 'withdrawn' OR withdrawn_at IS NOT NULL)
);
CREATE INDEX dk_qr_orders_status_sent_idx
  ON dk_qr_orders (tenant_id, status, sent_at DESC, id DESC);
CREATE INDEX dk_qr_orders_place_status_idx
  ON dk_qr_orders (tenant_id, place_id, status);
CREATE INDEX dk_qr_orders_sitting_status_idx
  ON dk_qr_orders (tenant_id, sitting_id, status)
  WHERE sitting_id IS NOT NULL;
CREATE INDEX dk_qr_orders_sent_idx
  ON dk_qr_orders (tenant_id, sent_at DESC, id DESC);
CREATE INDEX dk_qr_orders_unseated_idx
  ON dk_qr_orders (tenant_id, sent_at)
  WHERE status = 'waiting' AND place_owner = 'table' AND sitting_id IS NULL;
SELECT app.protect('dk_qr_orders');
GRANT SELECT, INSERT, UPDATE ON dk_qr_orders TO flicker_app;

CREATE TABLE dk_qr_order_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  item_id uuid NOT NULL,
  category_id uuid NOT NULL,
  variant_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  variant_name text CHECK (variant_name IS NULL OR length(btrim(variant_name)) BETWEEN 1 AND 120),
  chosen_choices jsonb NOT NULL DEFAULT '[]'::jsonb,
  priced_choices jsonb NOT NULL DEFAULT '[]'::jsonb,
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  amount jsonb NOT NULL,
  unit_paise bigint NOT NULL CHECK (unit_paise >= 0 AND unit_paise <= 1000000000),
  line_paise bigint NOT NULL CHECK (line_paise >= 0 AND line_paise <= 1000000000000),
  tax_class text NOT NULL,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  cancelled_at timestamptz,
  cancelled_reason text CHECK (cancelled_reason IS NULL OR length(btrim(cancelled_reason)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_qr_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_qr_order_lines_order_idx
  ON dk_qr_order_lines (tenant_id, order_id, created_at, id);
SELECT app.protect('dk_qr_order_lines');
GRANT SELECT, INSERT, UPDATE ON dk_qr_order_lines TO flicker_app;

CREATE TABLE dk_qr_send_requests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  cart_id uuid NOT NULL,
  cart_version integer NOT NULL CHECK (cart_version >= 1),
  order_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, cart_id, cart_version),
  FOREIGN KEY (tenant_id, cart_id) REFERENCES dk_qr_carts (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_qr_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_qr_send_requests');
GRANT SELECT, INSERT ON dk_qr_send_requests TO flicker_app;

CREATE TABLE dk_qr_order_history (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('sent', 'edited', 'accepted', 'auto_accepted', 'rejected', 'withdrawn', 'stage_changed', 'marked_paid', 'seated', 'sitting_merged')),
  actor_kind text NOT NULL CHECK (actor_kind IN ('diner', 'staff', 'owner', 'system')),
  actor_id uuid,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 120),
  snapshot jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_qr_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_qr_order_history_order_idx
  ON dk_qr_order_history (tenant_id, order_id, at, id);
SELECT app.protect('dk_qr_order_history');
GRANT SELECT, INSERT ON dk_qr_order_history TO flicker_app;

CREATE TABLE dk_qr_super_waiters (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  staff_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, staff_id)
);
SELECT app.protect('dk_qr_super_waiters');
GRANT SELECT, INSERT, UPDATE ON dk_qr_super_waiters TO flicker_app;
