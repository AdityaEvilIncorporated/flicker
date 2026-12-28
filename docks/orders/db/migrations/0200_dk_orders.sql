-- Orders (T-048). Lines, stages, cancellations and "paid" marks are only ever added. On the order
-- itself only its stage, place, number and closing may change. Nothing here can be deleted.
-- No column has "token" in its name: the owner's download leaves such columns out.

-- The letter in front of a device's token numbers. It belongs to that device for ever, or an old
-- token of one device could be made again by another.
CREATE TABLE dk_orders_letters (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Empty for orders that no device numbered, such as an owner's on their own computer.
  device_id uuid,
  letter text NOT NULL CHECK (letter ~ '^[A-HJ-NP-Z]{1,3}$'),
  -- A device may have had several. The one chosen last is in use.
  chosen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, letter),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_orders_letters');
GRANT SELECT, INSERT ON dk_orders_letters TO flicker_app;
GRANT UPDATE (chosen_at) ON dk_orders_letters TO flicker_app;

CREATE TABLE dk_orders_orders (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('dine_in', 'parcel', 'delivery')),
  phoned boolean NOT NULL DEFAULT false,
  -- Never the name or number: a copy would survive deletion.
  customer_id uuid,
  pickup_at timestamptz,
  -- Only for a held order: when to remind staff of it.
  remind_at timestamptz,
  place_kind text CHECK (place_kind IN ('table', 'spot')),
  place_id uuid,
  place_name text CHECK (length(btrim(place_name)) BETWEEN 1 AND 120),
  sitting_id uuid,
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  stage text NOT NULL CHECK (stage IN
    ('draft', 'waiting', 'accepted', 'preparing', 'ready', 'served', 'collected', 'cancelled')),
  -- As the setting was when it was placed.
  pay_first boolean NOT NULL DEFAULT false,
  -- The number called out at the counter, such as A-12 on this India day.
  number_day date,
  number_letter text CHECK (number_letter ~ '^[A-HJ-NP-Z]{1,3}$'),
  number integer CHECK (number BETWEEN 1 AND 9999),
  -- Made without internet and found to be in use already. Kept as printed, and shown to staff.
  number_doubtful boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN ('staff', 'diner', 'event')),
  made_offline boolean NOT NULL DEFAULT false,
  staff_id uuid,
  device_id uuid,
  placed_at timestamptz NOT NULL,
  -- Nothing is left to do: handed over and paid, cancelled, or its table was closed.
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(place_kind, place_id, place_name, sitting_id) IN (0, 4)),
  CHECK (num_nulls(number_day, number_letter, number) IN (0, 3)),
  CHECK (stage <> 'served' OR sitting_id IS NOT NULL),
  CHECK (stage <> 'collected' OR sitting_id IS NULL),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_orders_orders_number
  ON dk_orders_orders (tenant_id, number_day, number_letter, number) WHERE NOT number_doubtful;
CREATE INDEX dk_orders_orders_newest ON dk_orders_orders (tenant_id, created_at DESC, id DESC);
CREATE INDEX dk_orders_orders_open ON dk_orders_orders (tenant_id, created_at DESC, id DESC)
  WHERE closed_at IS NULL;
CREATE INDEX dk_orders_orders_sitting ON dk_orders_orders (tenant_id, sitting_id)
  WHERE sitting_id IS NOT NULL;
SELECT app.protect('dk_orders_orders');
GRANT SELECT, INSERT ON dk_orders_orders TO flicker_app;
GRANT UPDATE (stage, pay_first, place_id, place_name, sitting_id, number_day, number_letter, number,
              placed_at, closed_at, updated_at) ON dk_orders_orders TO flicker_app;

CREATE TABLE dk_orders_lines (
  tenant_id uuid NOT NULL,
  -- Belongs to one order for ever.
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 200),
  -- The order's own id for the lines it began with, otherwise the change that added it.
  added_with uuid NOT NULL,
  item_id uuid,
  category_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  variant_name text CHECK (length(btrim(variant_name)) BETWEEN 1 AND 120),
  choices jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(choices) = 'array'),
  parts jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parts) = 'array'),
  unit text NOT NULL CHECK (unit IN ('piece', 'gram')),
  -- Pieces or grams.
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  -- For one piece or one kilogram.
  unit_paise bigint NOT NULL CHECK (unit_paise BETWEEN 0 AND 1000000000),
  line_paise bigint NOT NULL CHECK (line_paise BETWEEN 0 AND 1000000000000),
  tax_class text CHECK (length(tax_class) BETWEEN 1 AND 40),
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  course integer CHECK (course BETWEEN 1 AND 9),
  hold boolean NOT NULL DEFAULT false,
  staff_id uuid,
  device_id uuid,
  added_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, order_id, position),
  CHECK (NOT hold OR course IS NOT NULL),
  CHECK (CASE unit WHEN 'piece' THEN line_paise = unit_paise * quantity
                   ELSE abs(line_paise * 1000 - unit_paise * quantity) <= 500 END),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_orders_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_orders_lines');
GRANT SELECT, INSERT ON dk_orders_lines TO flicker_app;

CREATE TABLE dk_orders_cancelled_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  line_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 120),
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it.
  approved_by uuid,
  cancelled_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, line_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_orders_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, line_id) REFERENCES dk_orders_lines (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_orders_cancelled_lines_order ON dk_orders_cancelled_lines (tenant_id, order_id);
SELECT app.protect('dk_orders_cancelled_lines');
GRANT SELECT, INSERT ON dk_orders_cancelled_lines TO flicker_app;

-- Every stage an order has been in.
CREATE TABLE dk_orders_stages (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN
    ('draft', 'waiting', 'accepted', 'preparing', 'ready', 'served', 'collected', 'cancelled')),
  -- Both empty when the kitchen's own progress moved it.
  staff_id uuid,
  device_id uuid,
  reached_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_orders_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_orders_stages_order ON dk_orders_stages (tenant_id, order_id, created_at);
SELECT app.protect('dk_orders_stages');
GRANT SELECT, INSERT ON dk_orders_stages TO flicker_app;

-- Staff said that this was paid at the counter. A label, not a payment record: no money is counted
-- from it. An order is marked as paid while its marks reach its total.
CREATE TABLE dk_orders_paid_marks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  staff_id uuid,
  device_id uuid,
  marked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_orders_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_orders_paid_marks_order ON dk_orders_paid_marks (tenant_id, order_id);
SELECT app.protect('dk_orders_paid_marks');
GRANT SELECT, INSERT ON dk_orders_paid_marks TO flicker_app;

-- Parties that have left, as Tables or QR ordering said. Nothing can be added for them. The id is
-- the sitting's.
CREATE TABLE dk_orders_ended_sittings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  ended_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_orders_ended_sittings');
GRANT SELECT, INSERT ON dk_orders_ended_sittings TO flicker_app;
