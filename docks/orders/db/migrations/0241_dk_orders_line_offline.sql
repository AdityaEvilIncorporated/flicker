-- The line was made without internet (T-092). That device may have printed it for the kitchen already,
-- so Printing gives it a moment to say so.
ALTER TABLE dk_orders_lines ADD COLUMN made_offline boolean NOT NULL DEFAULT false;
