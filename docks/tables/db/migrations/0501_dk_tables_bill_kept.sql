-- True when a party joined another with a bill marked due by hand, and no order that explains it.
-- The orders of the others say nothing about it, so it stays due until a waiter marks it again.
ALTER TABLE dk_tables_sittings ADD COLUMN bill_kept boolean NOT NULL DEFAULT false
  CHECK (NOT bill_kept OR bill = 'due');
