-- A guest sends an order and staff say yes to it later (T-077). Null: begun when it was saved here.
ALTER TABLE dk_orders_orders ADD COLUMN begun_at timestamptz;
