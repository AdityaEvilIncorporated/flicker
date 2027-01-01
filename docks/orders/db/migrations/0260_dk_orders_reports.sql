-- Reports (T-126) asks for the orders of some days.
CREATE INDEX dk_orders_orders_placed ON dk_orders_orders (tenant_id, placed_at);
CREATE INDEX dk_orders_cancelled_lines_time ON dk_orders_cancelled_lines (tenant_id, cancelled_at);
