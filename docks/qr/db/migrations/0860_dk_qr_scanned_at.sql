-- An order that a waiter scanned without internet (T-077): when that was, for the bill. `sent_at` stays
-- the moment it arrived, which is what the waiting time and the reminders count from.
ALTER TABLE dk_qr_orders ADD COLUMN scanned_at timestamptz;
