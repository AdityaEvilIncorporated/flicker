-- Pre-orders, takeaway orders from diners' phones, and the status a customer can look at (T-050).

-- What the address of an order's status page ends with. Made when somebody first asks for the link.
ALTER TABLE dk_orders_orders ADD COLUMN status_code text
  CHECK (status_code ~ '^[0-9a-hjkmnp-tv-z]{16}$');
-- When staff said yes to an order that a diner sent. Until then it is only a request.
ALTER TABLE dk_orders_orders ADD COLUMN confirmed_at timestamptz;
CREATE UNIQUE INDEX dk_orders_orders_status ON dk_orders_orders (tenant_id, status_code);
CREATE INDEX dk_orders_orders_held ON dk_orders_orders (tenant_id, pickup_at)
  WHERE stage = 'draft';
GRANT UPDATE (status_code, confirmed_at) ON dk_orders_orders TO flicker_app;

-- The name a diner typed with their order, which may not be the one on the customer list for that
-- number. It is emptied when the customer is deleted, also after a restore.
ALTER TABLE dk_orders_orders ADD COLUMN guest_name text
  CHECK (length(btrim(guest_name)) BETWEEN 1 AND 120);
GRANT UPDATE (guest_name) ON dk_orders_orders TO flicker_app;
SELECT app.forget_with_customer('dk_orders_orders', 'guest_name');
CREATE INDEX dk_orders_orders_customer ON dk_orders_orders (tenant_id, customer_id);
-- As for customers: an emptied name leaves its old copy in the file until a clean-up.
ALTER TABLE dk_orders_orders
  SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);

-- Which diners' phones look at an order now, so that they alone are told when it changes. Without
-- an order it is a pickup screen, which hears of every order. No personal data, removed after a day.
CREATE TABLE dk_orders_watchers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL,
  order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, visit_id, order_id)
);
CREATE INDEX dk_orders_watchers_order ON dk_orders_watchers (tenant_id, order_id);
CREATE INDEX dk_orders_watchers_old ON dk_orders_watchers (tenant_id, created_at);
SELECT app.protect('dk_orders_watchers');
GRANT SELECT, INSERT, DELETE ON dk_orders_watchers TO flicker_app;
-- For nothing but the isolation check: a mark is never changed.
GRANT UPDATE (created_at) ON dk_orders_watchers TO flicker_app;
