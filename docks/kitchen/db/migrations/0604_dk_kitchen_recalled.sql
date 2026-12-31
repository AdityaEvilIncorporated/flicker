-- When a cook last took back something that was called served (T-118). Who handed the order over before
-- that did not mean what is on the board again. It takes the place of `ended_at`, which stays unused: a
-- dock's migration never takes anything away.
ALTER TABLE dk_kitchen_orders ADD COLUMN recalled_at timestamptz;
