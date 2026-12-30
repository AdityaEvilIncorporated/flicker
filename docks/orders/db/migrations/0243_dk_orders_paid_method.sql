-- How the money came, when staff said so (T-110). Older marks do not know.
ALTER TABLE dk_orders_paid_marks ADD COLUMN method text
  CHECK (method IN ('cash', 'upi', 'card'));
