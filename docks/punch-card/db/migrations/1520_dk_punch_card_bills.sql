-- One stamp for each bill (T-094). With Billing on, a stamp belongs to a real bill. Without it, a meal,
-- an order or a typed number stands for one, as before.
ALTER TABLE dk_punch_card_stamps
  ADD COLUMN bill_id uuid,
  -- What the stamp stands for: every order of the bill or the meal, as it was then. A bill that has one
  -- of them gives no second stamp.
  ADD COLUMN order_ids uuid[] NOT NULL DEFAULT '{}',
  -- Part of a hash of the typed number. It says nothing about anybody, so it stays when the number is
  -- emptied with its customer, and the bill can still not be stamped again.
  ADD COLUMN reference_mark text CHECK (reference_mark ~ '^[0-9a-f]{8}$'),
  ADD CHECK (bill_id IS NULL OR (order_id IS NULL AND reference IS NULL)),
  ADD CHECK (reference IS NULL OR reference_mark IS NOT NULL);
CREATE UNIQUE INDEX dk_punch_card_stamps_bill ON dk_punch_card_stamps (tenant_id, bill_id, turn)
  WHERE bill_id IS NOT NULL;
CREATE UNIQUE INDEX dk_punch_card_stamps_mark
  ON dk_punch_card_stamps (tenant_id, day, reference_mark, turn) WHERE reference_mark IS NOT NULL;
CREATE INDEX dk_punch_card_stamps_orders ON dk_punch_card_stamps USING gin (order_ids);

-- How the guest's card looks.
ALTER TABLE dk_punch_card_rules
  ADD COLUMN theme text NOT NULL DEFAULT 'plain'
    CHECK (theme IN ('plain', 'leaf', 'spice', 'night'));
