-- Each outlet has its own (T-130).
SELECT app.keep_to_outlet('dk_orders_orders');

-- Orders that no device numbers get a letter for each outlet, so that no number is given out twice.
ALTER TABLE dk_orders_letters ADD COLUMN outlet_id uuid;
