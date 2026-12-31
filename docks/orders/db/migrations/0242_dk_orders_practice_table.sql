-- A practice order can also be at a practice table, or come from a practice code (T-087). At the counter
-- the rules of 0221 stay. It never has a number, a customer or a phone.
ALTER TABLE dk_orders_orders DROP CONSTRAINT dk_orders_orders_practice;
ALTER TABLE dk_orders_orders ADD CONSTRAINT dk_orders_orders_practice CHECK (
  NOT practice OR (number IS NULL AND customer_id IS NULL AND NOT phoned
                   AND (place_id IS NOT NULL
                        OR (stage <> 'draft' AND NOT made_offline AND source = 'staff')))
);
