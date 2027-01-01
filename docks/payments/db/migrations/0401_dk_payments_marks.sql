-- For each order, the marks that Orders has because of this bill. They are undone when a payment is
-- taken back and the bill is open again.
ALTER TABLE dk_payments_bills ADD COLUMN marks jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(marks) = 'object');
