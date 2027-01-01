-- Marks that no longer count, because the payment behind them was taken back (T-124). A mark is never
-- changed or deleted, so this is a row of its own.
CREATE TABLE dk_orders_undone_marks (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  mark_id uuid NOT NULL,
  staff_id uuid,
  device_id uuid,
  undone_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, mark_id),
  FOREIGN KEY (tenant_id, mark_id) REFERENCES dk_orders_paid_marks (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_orders_undone_marks');
GRANT SELECT, INSERT ON dk_orders_undone_marks TO flicker_app;
