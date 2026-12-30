-- A practice order (T-065), made while setting up. It is one from the start and for ever: the app may
-- not change the column. It has no number, customer or table, so nothing real counts it.
ALTER TABLE dk_orders_orders ADD COLUMN practice boolean NOT NULL DEFAULT false;
ALTER TABLE dk_orders_orders ADD CONSTRAINT dk_orders_orders_practice CHECK (
  NOT practice OR (number IS NULL AND customer_id IS NULL AND NOT phoned AND place_id IS NULL
                   AND stage <> 'draft' AND NOT made_offline AND source = 'staff')
);
