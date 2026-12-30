-- Dishes that staff add in the Orders dock wait for the guests too (T-086).

-- Which screens they were picked in. Lines from Orders keep their course, and may be typed by hand.
ALTER TABLE dk_qr_order_changes ADD COLUMN asked_in text NOT NULL DEFAULT 'qr'
  CHECK (asked_in IN ('qr', 'orders'));

-- A device may bring several that were added without internet, and none may be lost. The guests are
-- still asked one thing at a time, so the next ones are queued until the one before is answered.
ALTER TABLE dk_qr_order_changes DROP CONSTRAINT dk_qr_order_changes_status_check;
ALTER TABLE dk_qr_order_changes ADD CONSTRAINT dk_qr_order_changes_status_check CHECK (status IN
  ('queued', 'waiting', 'agreed', 'confirmed_at_table', 'declined', 'withdrawn', 'closed'));
ALTER TABLE dk_qr_order_changes DROP CONSTRAINT dk_qr_order_changes_check;
ALTER TABLE dk_qr_order_changes ADD CONSTRAINT dk_qr_order_changes_check
  CHECK ((status IN ('queued', 'waiting')) = (decided_at IS NULL));
ALTER TABLE dk_qr_order_changes ADD CONSTRAINT dk_qr_order_changes_asked_in_orders_check
  CHECK (asked_in = 'orders' AND kind = 'add' OR asked_in = 'qr' AND status <> 'queued');
