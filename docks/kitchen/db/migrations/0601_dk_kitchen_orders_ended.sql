-- When Orders said that this order was handed over. That clears the board once: what the cook puts
-- back after it stays there.
ALTER TABLE dk_kitchen_orders ADD COLUMN ended_at timestamptz;
