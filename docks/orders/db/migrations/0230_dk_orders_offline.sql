-- Orders without internet (T-051).

-- Accepted by a manager after its party had left. The message that the party left may come later
-- still, and must not take it off the open list: nobody has been asked to pay for it yet.
ALTER TABLE dk_orders_orders ADD COLUMN stays_open boolean NOT NULL DEFAULT false;
GRANT UPDATE (stays_open) ON dk_orders_orders TO flicker_app;

-- Earlier tries of the same diner that got no answer, and that this order took the place of. One
-- that arrives after it is refused, so that a changed order is never made beside the first.
ALTER TABLE dk_orders_orders ADD COLUMN replaces uuid[]
  CHECK (cardinality(replaces) BETWEEN 1 AND 20);
CREATE INDEX dk_orders_orders_replaces ON dk_orders_orders USING gin (replaces)
  WHERE replaces IS NOT NULL;
GRANT UPDATE (replaces) ON dk_orders_orders TO flicker_app;
