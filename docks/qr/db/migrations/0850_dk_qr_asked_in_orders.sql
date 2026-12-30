-- Dishes that staff add in the Orders dock wait for the guests too (T-086).

-- Which screens they were picked in. Lines from Orders keep their course, and may be typed by hand.
ALTER TABLE dk_qr_order_changes ADD COLUMN asked_in text NOT NULL DEFAULT 'qr'
  CHECK (asked_in IN ('qr', 'orders'));
ALTER TABLE dk_qr_order_changes ADD CHECK (asked_in = 'qr' OR kind = 'add');

-- A device may bring several that were added without internet. None may be lost, so they wait side by
-- side, and the guests answer them one after another.
DROP INDEX dk_qr_order_changes_one_waiting_idx;
CREATE UNIQUE INDEX dk_qr_order_changes_one_waiting_idx
  ON dk_qr_order_changes (tenant_id, order_id)
  WHERE status = 'waiting' AND asked_in = 'qr';
